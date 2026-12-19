/* HALIDE — video support.
   The photo engine (gradeRows/stageB in index.html) runs per pixel on the CPU, which is far too slow for 30 fps.
   This file ports the same maths to a WebGL fragment shader so every preset, slider and toggle works on video too.
   Presets are NOT duplicated: the shader is fed from the same PRESETS array via prep(), so new looks added in
   presets/more.js work on video automatically.
   Export records the graded canvas (plus the clip's audio) with MediaRecorder, in real time. */
const VMAX=1920;                       // longest edge of the video working canvas (preview and export)
const vid=$('#vid'),glc=$('#gl'),vbar=$('#vbar'),vs=$('#vs'),vt=$('#vt'),vp=$('#vp');
let gl,GP={},TX={},FB={},glPre=null,GU=null,rafOn=false,scrub=false,vurl='',dustKey='',DUST=new Float32Array(64);
let exporting=false,cancelExp=false,cancelWhy='',capTrack=null,lastCap=-1,actx,asrc,spk,adest;

/* ---------- shaders ---------- */
const VS='attribute vec2 p;varying vec2 vUV;void main(){vUV=p*.5+.5;gl_Position=vec4(p,0.,1.);}';
const HDR=`#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUV;
const vec3 LW=vec3(.2126,.7152,.0722);
float ss(float a,float b,float x){x=clamp((x-a)/(b-a),0.,1.);return x*x*(3.-2.*x);}
`;
/* 1. colour grade: exposure > WB > (matrix/mono) > tonal > contrast > curves > HSL+vibrance/sat > split toning > calibration */
const FS_GRADE=`
uniform sampler2D uSrc,uLut;
uniform float uEx,uK,uSat,uVi,uMxOn,uCalOn;
uniform vec2 uWB;
uniform vec4 uTone,uMono,uSplit;
uniform vec3 uMx0,uMx1,uMx2,uCal0,uCal1,uCal2,uSA,uSB;
uniform vec3 uB[8];
vec3 band(float j){vec3 v=uB[0];if(j>.5)v=uB[1];if(j>1.5)v=uB[2];if(j>2.5)v=uB[3];if(j>3.5)v=uB[4];if(j>4.5)v=uB[5];if(j>5.5)v=uB[6];if(j>6.5)v=uB[7];return v;}
vec3 lutc(vec3 v){vec3 i=(floor(clamp(v,0.,1.)*1023.+.5)+.5)/1024.;
 return vec3(texture2D(uLut,vec2(i.r,.5)).r,texture2D(uLut,vec2(i.g,.5)).g,texture2D(uLut,vec2(i.b,.5)).b);}
vec3 rgb2hsl(vec3 c){float mx=max(c.r,max(c.g,c.b)),mn=min(c.r,min(c.g,c.b)),l=(mx+mn)*.5,d=mx-mn,h=0.,s=0.;
 if(d>1e-5){s=d/(1.-abs(2.*l-1.)+1e-6);
  if(mx==c.r)h=(c.g-c.b)/d+(c.g<c.b?6.:0.);else if(mx==c.g)h=(c.b-c.r)/d+2.;else h=(c.r-c.g)/d+4.;h*=60.;}
 return vec3(h,s,l);}
float hf(float p,float q,float t){t-=floor(t);if(t<1./6.)return p+(q-p)*6.*t;if(t<.5)return q;if(t<2./3.)return p+(q-p)*(2./3.-t)*6.;return p;}
vec3 hsl2rgb(float h,float s,float l){h-=floor(h);float q=l<.5?l*(1.+s):l+s-l*s,p=2.*l-q;return vec3(hf(p,q,h+1./3.),hf(p,q,h),hf(p,q,h-1./3.));}
void main(){
 vec3 c=texture2D(uSrc,vUV).rgb*uEx;
 c.r+=uWB.x+uWB.y*.5;c.b+=-uWB.x+uWB.y*.5;c.g-=uWB.y;
 if(uMxOn>.5)c=vec3(dot(uMx0,c),dot(uMx1,c),dot(uMx2,c));
 if(uMono.w>.5)c=vec3(dot(c,uMono.rgb));
 float L=clamp(dot(c,LW),0.,1.);
 float dl=uTone.x*.0030*(1.-L)*(1.-L)+uTone.y*.0030*L*L+uTone.z*.0012*ss(.5,1.,L)+uTone.w*.0016*(1.-ss(0.,.5,L));
 c=clamp((c+dl-.5)*uK+.5,0.,1.);
 c=lutc(c);
 if(uMono.w<.5){
  vec3 q=rgb2hsl(c);float h=q.x,sa=q.y,l=q.z;
  if(sa>1e-4){
   float j,c1,c2;
   if(h<30.){j=0.;c1=0.;c2=30.;}else if(h<60.){j=1.;c1=30.;c2=60.;}else if(h<120.){j=2.;c1=60.;c2=120.;}
   else if(h<180.){j=3.;c1=120.;c2=180.;}else if(h<240.){j=4.;c1=180.;c2=240.;}else if(h<270.){j=5.;c1=240.;c2=270.;}
   else if(h<320.){j=6.;c1=270.;c2=320.;}else{j=7.;c1=320.;c2=360.;}
   float j2=j>6.5?0.:j+1.;
   float t=ss(0.,1.,(h-c1)/(c2-c1)),wt=ss(0.,.3,sa);
   vec3 b0=band(j),b1=band(j2),d=b0+(b1-b0)*t;
   h+=d.x*.3*wt;sa*=1.+d.y/100.*wt;l=clamp(l+d.z/100.*.28*wt*(1.-abs(2.*l-1.)),0.,1.);
   sa*=uSat*(1.+uVi*.008*(1.-sa));sa=clamp(sa,0.,1.);
  }
  c=hsl2rgb(h/360.,sa,l);
 }
 if(uSplit.w>.5){float bal=uSplit.x*.004,sw=1.-ss(0.,.7,L-bal),hw=ss(.3,1.,L-bal),
   sa=uSplit.y/100.*sw*1.2,sb=uSplit.z/100.*hw*1.2;c+=uSA*sa+uSB*sb;}
 if(uCalOn>.5)c=vec3(dot(uCal0,c),dot(uCal1,c),dot(uCal2,c));
 gl_FragColor=vec4(clamp(c,0.,1.),1.);
}`;
/* 2. halation mask: highlights of the graded frame at 1/8 size (4 taps, so it does not shimmer on moving video) */
const FS_MASK=`
uniform sampler2D uA;uniform vec2 uPx;
float m(vec2 uv){return ss(.7,.98,dot(texture2D(uA,uv).rgb,LW));}
void main(){vec2 o=uPx*1.5;float v=.25*(m(vUV+o)+m(vUV-o)+m(vUV+vec2(o.x,-o.y))+m(vUV+vec2(-o.x,o.y)));gl_FragColor=vec4(v,v,v,1.);}`;
/* 3. box blur (run 3x horizontal + 3x vertical, like the photo engine) */
const FS_BLUR=`
uniform sampler2D uT;uniform vec2 uStep;uniform float uRad;
void main(){float s=0.;for(int i=-16;i<=16;i++){if(abs(float(i))<=uRad)s+=texture2D(uT,vUV+uStep*float(i)).r;}
 float v=s/(2.*uRad+1.);gl_FragColor=vec4(v,v,v,1.);}`;
/* 4. final: halation add, animated grain, dust, intensity mix with the untouched frame */
const FS_FINAL=`
uniform sampler2D uSrc,uA,uHal;
uniform float uK,uHalOn,uAmt,uCell,uRo,uSeed;
uniform vec4 uDust[16];
float hs(vec2 p,float s){vec3 p3=fract(vec3(p.xyx)*.1031+s*.0713);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
float vn(vec2 p,float s){vec2 i=floor(p),f=p-i;f=f*f*(3.-2.*f);
 float a=hs(i,s),b=hs(i+vec2(1.,0.),s),c=hs(i+vec2(0.,1.),s),d=hs(i+vec2(1.,1.),s);
 return a+(b-a)*f.x+(c-a)*f.y+(a-b-c+d)*f.x*f.y;}
void main(){
 vec3 o=texture2D(uSrc,vUV).rgb,f=texture2D(uA,vUV).rgb;
 if(uHalOn>.5){float g=texture2D(uHal,vUV).r*.5;f=clamp(f+vec3(g,g*.42,g*.18),0.,1.);}
 vec2 p=gl_FragCoord.xy-.5;
 if(uAmt>0.){float L=dot(f,LW);
  float n=((vn(p/uCell,uSeed)+uRo*vn(p*2./uCell,uSeed+7.))/(1.+uRo)-.5)*2.4,e=2.*L-1.;
  f=clamp(f+n*uAmt*(1.-.7*e*e),0.,1.);}
 for(int i=0;i<16;i++){vec4 d=uDust[i];if(d.z>0.){float q=1.-length(p-d.xy)/(d.z+.7);if(q>0.)f+=q*d.w;}}
 gl_FragColor=vec4(mix(o,clamp(f,0.,1.),uK),1.);
}`;

/* ---------- GL plumbing ---------- */
function mkProg(fs){const p=gl.createProgram();
 for(const[t,s]of[[gl.VERTEX_SHADER,VS],[gl.FRAGMENT_SHADER,HDR+fs]]){const sh=gl.createShader(t);gl.shaderSource(sh,s);gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error('Shader error: '+gl.getShaderInfoLog(sh));gl.attachShader(p,sh)}
 gl.bindAttribLocation(p,0,'p');gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error('Link error: '+gl.getProgramInfoLog(p));p.u={};return p}
const loc=(p,n)=>n in p.u?p.u[n]:(p.u[n]=gl.getUniformLocation(p,n));
function mkTex(w,h,f){const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,f);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,f);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 if(w)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);return t}
function mkTarget(w,h){const tex=mkTex(w,h,gl.LINEAR),fb=gl.createFramebuffer();
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);return{tex,fb,w,h}}
function freeTarget(t){if(t){gl.deleteTexture(t.tex);gl.deleteFramebuffer(t.fb)}}
function draw(t,w,h){gl.bindFramebuffer(gl.FRAMEBUFFER,t?t.fb:null);gl.viewport(0,0,t?t.w:w,t?t.h:h);gl.drawArrays(gl.TRIANGLES,0,3)}
function initGL(){
 gl=glc.getContext('webgl',{preserveDrawingBuffer:true,antialias:false,alpha:false,premultipliedAlpha:false,powerPreference:'high-performance'});
 if(!gl)throw Error('Video needs WebGL, which this browser has turned off or does not support.');
 GP={gr:mkProg(FS_GRADE),mk:mkProg(FS_MASK),bl:mkProg(FS_BLUR),fn:mkProg(FS_FINAL)};
 gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
 gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
 TX.src=mkTex(0,0,gl.LINEAR);TX.lut=mkTex(1024,1,gl.NEAREST);
 glc.addEventListener('webglcontextlost',e=>{e.preventDefault();msg('The graphics context was lost. Reload the page to continue with video.',1)})}
function sizeGL(w,h){glc.width=w;glc.height=h;freeTarget(FB.A);freeTarget(FB.M1);freeTarget(FB.M2);
 FB.A=mkTarget(w,h);const sw=Math.ceil(w/8),sh=Math.ceil(h/8);FB.M1=mkTarget(sw,sh);FB.M2=mkTarget(sw,sh);glPre=null}

/* per-preset uniforms, rebuilt only when the preset changes (reuses the photo engine's prep()) */
function ensureP(P){if(glPre===P.id)return;const E=getE(P),a=P.a,lut=new Uint8Array(4096);
 for(let i=0;i<1024;i++){lut[i*4]=Math.round(E.luts[0][i]*255);lut[i*4+1]=Math.round(E.luts[1][i]*255);lut[i*4+2]=Math.round(E.luts[2][i]*255);lut[i*4+3]=255}
 gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,TX.lut);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
 gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1024,1,0,gl.RGBA,gl.UNSIGNED_BYTE,lut);
 const B=new Float32Array(24);for(let i=0;i<8;i++){B[i*3]=E.bH[i];B[i*3+1]=E.bS[i];B[i*3+2]=E.bL[i]}
 const f3=v=>new Float32Array(v),mx=P.mx,cal=E.cal;
 GU={ex:Math.pow(2,a.ex),wb:[a.te*.0022,a.ti*.0018],tone:f3([a.sh,a.hi,a.wh,a.bl]),k:1+(a.co+a.dh*.5+a.cl*.3)*.0075,sat:1+a.sa/100,vi:a.vi,
  mono:f3(P.mono?[P.mono[0],P.mono[1],P.mono[2],1]:[0,0,0,0]),mxOn:mx?1:0,mx:mx?[f3(mx.slice(0,3)),f3(mx.slice(3,6)),f3(mx.slice(6,9))]:[f3([1,0,0]),f3([0,1,0]),f3([0,0,1])],
  split:f3(P.split?[P.split.bal||0,P.split.s[1],P.split.h[1],1]:[0,0,0,0]),sa:f3(E.sc?E.sc[0]:[0,0,0]),sb:f3(E.sc?E.sc[1]:[0,0,0]),
  calOn:cal?1:0,cal:cal?[f3(cal.slice(0,3)),f3(cal.slice(3,6)),f3(cal.slice(6,9))]:[f3([1,0,0]),f3([0,1,0]),f3([0,0,1])],B};
 glPre=P.id}

/* dust: a few flecks that live for ~1/12 s, so on video they flicker past like real dust on the gate */
function dustFor(t,w,h,on){const D=DUST;if(!on){D.fill(0);dustKey='';return D}const tk=Math.floor(t*12),key=tk+':'+w+'x'+h;
 if(key===dustKey)return D;dustKey=key;D.fill(0);
 let a=((seed>>>0)^Math.imul(tk+1,2654435761))>>>0;const rnd=()=>{a=a+0x6D2B79F5|0;let q=Math.imul(a^a>>>15,1|a);q=q+Math.imul(q^q>>>7,61|q)^q;return((q^q>>>14)>>>0)/4294967296};
 const n=rnd()<.4?0:3+Math.floor(rnd()*8),sc=Math.max(w,h)/1600;
 for(let i=0;i<n;i++){D[i*4]=rnd()*w;D[i*4+1]=rnd()*h;D[i*4+2]=(.6+rnd()*1.4)*sc;const A=.2+rnd()*.25,dk=rnd()<.35;D[i*4+3]=(dk?-A*200:A*220)/255}
 return D}

/* ---------- render one frame ---------- */
function vrender(){
 if(!gl||vid.readyState<2)return;
 const P=cur(),w=pw,h=ph,t=vid.currentTime;ensureP(P);const U=GU;
 gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,TX.src);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
 gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,vid);
 gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,TX.lut);
 /* grade */
 let g=GP.gr;gl.useProgram(g);
 gl.uniform1i(loc(g,'uSrc'),0);gl.uniform1i(loc(g,'uLut'),1);gl.uniform1f(loc(g,'uEx'),U.ex);gl.uniform2f(loc(g,'uWB'),U.wb[0],U.wb[1]);
 gl.uniform4fv(loc(g,'uTone'),U.tone);gl.uniform1f(loc(g,'uK'),U.k);gl.uniform1f(loc(g,'uSat'),U.sat);gl.uniform1f(loc(g,'uVi'),U.vi);
 gl.uniform4fv(loc(g,'uMono'),U.mono);gl.uniform1f(loc(g,'uMxOn'),U.mxOn);
 gl.uniform3fv(loc(g,'uMx0'),U.mx[0]);gl.uniform3fv(loc(g,'uMx1'),U.mx[1]);gl.uniform3fv(loc(g,'uMx2'),U.mx[2]);
 gl.uniform3fv(loc(g,'uB'),U.B);gl.uniform4fv(loc(g,'uSplit'),U.split);gl.uniform3fv(loc(g,'uSA'),U.sa);gl.uniform3fv(loc(g,'uSB'),U.sb);
 gl.uniform1f(loc(g,'uCalOn'),U.calOn);gl.uniform3fv(loc(g,'uCal0'),U.cal[0]);gl.uniform3fv(loc(g,'uCal1'),U.cal[1]);gl.uniform3fv(loc(g,'uCal2'),U.cal[2]);
 draw(FB.A);
 /* halation */
 gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,FB.A.tex);
 let hal=FB.M1;
 if(S.ha){
  const m=GP.mk;gl.useProgram(m);gl.uniform1i(loc(m,'uA'),2);gl.uniform2f(loc(m,'uPx'),1/w,1/h);draw(FB.M1);
  const b=GP.bl,rad=Math.max(2,Math.round(FB.M1.w/45));gl.useProgram(b);gl.uniform1i(loc(b,'uT'),3);gl.uniform1f(loc(b,'uRad'),rad);
  const pass=(i,o,dx,dy)=>{gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,i.tex);gl.uniform2f(loc(b,'uStep'),dx,dy);draw(o)};
  for(let n=0;n<3;n++){pass(FB.M1,FB.M2,1/FB.M1.w,0);pass(FB.M2,FB.M1,0,1/FB.M1.h)}}
 gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,hal.tex);
 /* final */
 const f=GP.fn,LE=Math.max(w,h),cr=S.cs<1?.7:S.cs>1?1.25:1;gl.useProgram(f);
 gl.uniform1i(loc(f,'uSrc'),0);gl.uniform1i(loc(f,'uA'),2);gl.uniform1i(loc(f,'uHal'),3);
 gl.uniform1f(loc(f,'uK'),S.k/100);gl.uniform1f(loc(f,'uHalOn'),S.ha?1:0);gl.uniform1f(loc(f,'uAmt'),S.ga/100*.30);
 gl.uniform1f(loc(f,'uCell'),(.7+P.g[1]*S.cs/50)*(LE/1600));gl.uniform1f(loc(f,'uRo'),clamp(P.g[2]/100*cr));
 gl.uniform1f(loc(f,'uSeed'),((seed>>>0)%97)+(Math.floor(t*24)%311));   /* grain re-rolls 24 times a second, like film */
 gl.uniform4fv(loc(f,'uDust'),dustFor(t,w,h,S.du));
 draw(null,w,h);
 if(exporting&&capTrack&&capTrack.requestFrame&&t!==lastCap){capTrack.requestFrame();lastCap=t}}
window.vrender=vrender;

/* ---------- playback UI ---------- */
const mmss=s=>{s=isFinite(s)?Math.max(0,s):0;return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')};
let lastPct=-1;
function vtick(){if(mode!='video'){rafOn=false;return}requestAnimationFrame(vtick);
 const playing=!vid.paused&&!vid.ended;
 if((vdirty||playing)&&vid.readyState>=2){vdirty=0;try{vrender()}catch(e){msg('Video render failed: '+e.message,1)}}
 if(!scrub)vs.value=vid.duration?vid.currentTime/vid.duration*1000:0;
 vt.textContent=mmss(vid.currentTime)+' / '+mmss(vid.duration);
 vp.textContent=playing?'❚❚':'▶';vp.setAttribute('aria-label',playing?'Pause':'Play');
 if(exporting&&vid.duration){const p=Math.round(vid.currentTime/vid.duration*100);if(p!==lastPct){lastPct=p;msg('Recording… '+p+'% · keep this tab in front')}}}
const startTick=()=>{if(!rafOn){rafOn=true;requestAnimationFrame(vtick)}};
const togglePlay=()=>{if(vid.paused||vid.ended){if(vid.ended)vid.currentTime=0;vid.play().catch(()=>{})}else vid.pause()};
vp.onclick=togglePlay;
vs.oninput=()=>{scrub=true;if(vid.duration)vid.currentTime=vs.value/1000*vid.duration;vdirty=1};vs.onchange=()=>scrub=false;
$('#vm').onclick=e=>{vid.muted=!vid.muted;e.currentTarget.setAttribute('aria-pressed',vid.muted)};
$('#vl').onclick=e=>{vid.loop=!vid.loop;e.currentTarget.setAttribute('aria-pressed',vid.loop)};
['seeked','loadeddata','seeking'].forEach(n=>vid.addEventListener(n,()=>vdirty=1));
$('#frame').addEventListener('click',()=>{if(mode=='video'&&!cmp&&!exporting)togglePlay()});
addEventListener('keydown',e=>{if(e.code=='Space'&&mode=='video'&&!exporting&&!/^(INPUT|BUTTON|SELECT|TEXTAREA)$/.test(e.target.tagName)){e.preventDefault();togglePlay()}});
function saveBlob(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),4000)}
$('#vf').onclick=()=>{if(!gl||vid.readyState<2)return;vrender();glc.toBlob(b=>b&&saveBlob(b,fileName+'-halide-'+S.id+'-'+mmss(vid.currentTime).replace(':','m')+'s.png'),'image/png')};

/* ---------- mode switching ---------- */
const vmimes={mp4:['video/mp4;codecs=avc1.640028,mp4a.40.2','video/mp4;codecs=avc1.4d0028,mp4a.40.2','video/mp4;codecs=avc1,mp4a.40.2','video/mp4;codecs=avc1','video/mp4'],
 webm:['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm']};
const vFmts=()=>typeof MediaRecorder=='undefined'?[]:[['mp4','MP4 (H.264)'],['webm','WebM']].filter(([k])=>vmimes[k].some(m=>MediaRecorder.isTypeSupported(m)));
function setMode(m){mode=m;const v=m=='video';
 cv.hidden=v;glc.hidden=!v;vbar.hidden=!v;
 if(v)og.hidden=true;else{vid.pause();vid.style.visibility='hidden'}
 const o=v?vFmts().map(([k,n])=>'<option value="'+k+'">'+n+'</option>').join(''):'<option value="jpeg">JPEG</option><option value="png">PNG</option>';
 $('#fmt').innerHTML=o;$('#qw').hidden=v||$('#fmt').value=='png';$('#vqw').hidden=!v;
 $('#meta').textContent=v?'Video is graded at '+pw+'×'+ph+' and recorded in real time, so export takes as long as the clip.':'Full-resolution export at original dimensions.';
 $('#exp').textContent=v?'Export video':'Export';$('#fname').dataset.m=m;
 if(v)startTick()}
window.setMode=setMode;

/* ---------- load ---------- */
const seekTo=t=>new Promise(r=>{const d=()=>{vid.removeEventListener('seeked',d);clearTimeout(to);r()},to=setTimeout(d,1500);vid.addEventListener('seeked',d);vid.currentTime=t});
async function loadVideo(f){
 try{
  if(exporting)return;
  if(!gl)initGL();
  msg('Reading video…');vid.pause();
  const url=URL.createObjectURL(f);
  await new Promise((res,rej)=>{const cl=()=>{vid.removeEventListener('loadeddata',ok);vid.removeEventListener('error',bad)},
   ok=()=>{cl();res()},bad=()=>{cl();rej(Error('This video could not be decoded by your browser. MP4 (H.264) and WebM usually work; try converting the clip.'))};
   vid.addEventListener('loadeddata',ok);vid.addEventListener('error',bad);vid.src=url});
  if(vurl)URL.revokeObjectURL(vurl);vurl=url;
  const vw=vid.videoWidth,vh=vid.videoHeight,dur=vid.duration||0;
  if(!vw||!vh)throw Error('No picture was found in this file. It may be audio only.');
  const sc=Math.min(1,VMAX/Math.max(vw,vh));pw=Math.max(2,Math.round(vw*sc)&~1);ph=Math.max(2,Math.round(vh*sc)&~1);
  src=null;bmp=null;cache.a=null;sizeGL(pw,ph);setMode('video');
  vid.loop=true;vid.muted=false;$('#vl').setAttribute('aria-pressed',true);$('#vm').setAttribute('aria-pressed',false);
  await seekTo(dur>1?Math.min(1,dur*.1):0);
  const t=document.createElement('canvas');t.width=112;t.height=75;const tx=t.getContext('2d',{willReadFrequently:true}),z=Math.max(112/vw,75/vh);
  tx.drawImage(vid,(112-vw*z)/2,(75-vh*z)/2,vw*z,vh*z);thumb=tx.getImageData(0,0,112,75);
  fileName=f.name.replace(/\.[^.]+$/,'');seed=[...f.name].reduce((a,ch)=>a*31+ch.charCodeAt(0)|0,f.size|0);dustKey='';
  $('#fname').textContent=f.name+' · '+vw+'×'+vh+' · '+mmss(dur);$('#empty').hidden=true;$('#frame').hidden=$('#tools').hidden=false;$('#exp').disabled=false;
  fit();if(!hist.length){commit();setPreset(S.id)}drawThumbs();vdirty=1;cmpApply();msg('Press space or ▶ to play.')
 }catch(e){msg(e.message,1)}}
window.loadVideo=loadVideo;

/* ---------- export (real-time capture of the graded canvas + the clip's audio) ---------- */
function audioGraph(){if(actx)return;actx=new(window.AudioContext||window.webkitAudioContext)();asrc=actx.createMediaElementSource(vid);
 spk=actx.createGain();adest=actx.createMediaStreamDestination();asrc.connect(spk);spk.connect(actx.destination);asrc.connect(adest)}
const lockUI=on=>{['#panel','#strip-wrap','#vbar'].forEach(s=>$(s).inert=on);['#load','#undo','#redo'].forEach(s=>$(s).disabled=on);if(!on)sync()};
document.addEventListener('visibilitychange',()=>{if(document.hidden&&exporting){cancelExp=true;cancelWhy='Export cancelled: the tab went to the background, which pauses rendering. Keep it in front and try again.'}});
async function exportVideo(){
 const btn=$('#exp');
 if(exporting){cancelExp=true;cancelWhy='Export cancelled.';return}
 if(!gl||vid.readyState<2)return;
 const kind=$('#fmt').value,mime=kind&&vmimes[kind]&&vmimes[kind].find(m=>MediaRecorder.isTypeSupported(m));
 if(!mime){msg('This browser cannot record video. Try recent Chrome, Edge, Firefox or Safari.',1);return}
 const P=cur(),wasLoop=vid.loop,wasMuted=vid.muted,chunks=[];let rec,stream,ok=false;
 exporting=true;cancelExp=false;cancelWhy='';lastPct=-1;btn.textContent='Cancel';lockUI(true);
 try{
  vid.pause();vid.loop=false;await seekTo(0);vrender();
  audioGraph();await actx.resume();spk.gain.value=0;vid.muted=false;     /* silent while recording, audio still captured */
  let cs=glc.captureStream(0);capTrack=cs.getVideoTracks()[0];
  if(!capTrack.requestFrame){cs.getTracks().forEach(t=>t.stop());cs=glc.captureStream(30);capTrack=null}
  stream=new MediaStream([...cs.getVideoTracks(),...adest.stream.getAudioTracks()]);
  rec=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:+$('#vq').value*1e6,audioBitsPerSecond:192000});
  rec.ondataavailable=e=>e.data&&e.data.size&&chunks.push(e.data);
  const stopped=new Promise(r=>rec.onstop=r),ended=new Promise(r=>vid.addEventListener('ended',r,{once:true}));
  lastCap=-1;rec.start(1000);await vid.play();
  await Promise.race([ended,new Promise(r=>{const iv=setInterval(()=>{if(cancelExp){clearInterval(iv);r()}},150)})]);
  vid.pause();
  if(!cancelExp){vrender();await new Promise(r=>setTimeout(r,350));ok=true}
  rec.stop();await stopped;
  if(ok){const blob=new Blob(chunks,{type:mime.split(';')[0]});
   if(!blob.size)throw Error('The browser recorded no data.');
   saveBlob(blob,fileName+'-halide-'+P.id+'.'+(kind=='mp4'?'mp4':'webm'));msg('Exported '+pw+'×'+ph+' '+kind.toUpperCase()+' · '+(blob.size/1048576).toFixed(1)+' MB.')}
  else msg(cancelWhy||'Export cancelled.',!!cancelWhy&&cancelWhy!='Export cancelled.')
 }catch(e){try{rec&&rec.state!='inactive'&&rec.stop()}catch(_){}msg('Video export failed: '+e.message,1)}
 finally{if(stream)stream.getTracks().forEach(t=>t.stop());capTrack=null;if(spk)spk.gain.value=1;vid.muted=wasMuted;vid.loop=wasLoop;
  exporting=false;btn.textContent='Export video';lockUI(false);vdirty=1}}
window.exportVideo=exportVideo;
