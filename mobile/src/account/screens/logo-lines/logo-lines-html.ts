import { LOGO_LINES_FLOW } from './logo-lines-flow'

/** The moment the still picture shows, so the first live frame is the same one. */
const STILL_AT_S = 8

type LogoLinesLook = {
  /** The greys of the lines and of the page under them, as `#rrggbb`. */
  ink: string
  page: string
  /** Points of the phone per point of the art. */
  scale: number
}

const VERTEX = `attribute vec4 a;attribute vec4 b;attribute vec2 c;uniform vec4 view;uniform float px,t;
varying float vd,vw,va,vt,vo;
void main(){float hw=b.z*px,e=max(hw,.5)+1.6,x=a.x+t*52.;vec2 p=a.xy;
// The whole wake shares one wave, so its lines never cross; at the mark it is still.
float up=exp(-pow((a.y-226.)/58.,2.))*smoothstep(338.,90.,a.x),lo=exp(-pow((a.y-398.)/52.,2.))*smoothstep(322.,90.,a.x);
float d=up*(7.5*sin(x*.0604+a.y*.018)+.8*sin(x*.1208-a.y*.03+1.))+lo*(7.*sin(x*.0604+a.y*.016+2.7)+.7*sin(x*.1208+a.y*.03))+1.1*sin(x*.0302+a.y*.021);
p.y+=d*min(1.,max(0.,b.w-3.)/26.);p=(p+a.zw*e/px-view.xy)/view.zw;
gl_Position=vec4(p.x*2.-1.,1.-p.y*2.,0.,1.);vd=c.x*e;vw=hw;va=b.y;vt=b.x;vo=c.y;}`

// Every line's light repeats at its own offset, so the whole never visibly starts over.
const FRAGMENT = `precision highp float;uniform float t,ink;varying float vd,vw,va,vt,vo;
void main(){float s=max(vw,.42)+.62,cover=exp(-vd*vd/(s*s))*min(1.,vw/.42)*.95;
float x=mod(t*92.-vt+vo,330.),light=smoothstep(0.,30.,x)*pow(max(0.,1.-x/235.),1.6);
float k=min(1.,va*(.55+1.15*light))*cover;gl_FragColor=vec4(vec3(ink)*k,k);}`

// Runs in the page: plain JavaScript that every WebView the app supports knows.
const PROGRAM = `
var cv=document.getElementById('c'),g=cv.getContext('webgl',{alpha:false,antialias:false,powerPreference:'low-power'});
function say(m){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(m)}
function un(s,T){var r=atob(s),b=new Uint8Array(r.length);for(var i=0;i<r.length;i++)b[i]=r.charCodeAt(i);return new T(b.buffer)}
var until=0,asked=0,last=0,speed=0,slow=0,t=LOOK.at;
function chance(n){var v=Math.sin(n*91.7)*4731.3;return v-Math.floor(v)}
function start(){
  var P=un(FLOW.points,Int16Array),K=un(FLOW.looks,Uint8Array),v=[],ix=[],k=0;
  for(var l=0;l<FLOW.lines.length;l+=2){var n=FLOW.lines[l],id=FLOW.lines[l+1],from=chance(id+3)*330;
    for(var i=0;i<n;i++){var q=k+i,h=Math.max(0,i-1)+k,j=Math.min(n-1,i+1)+k;
      var dx=(P[j*3]-P[h*3])/32,dy=(P[j*3+1]-P[h*3+1])/32,L=Math.hypot(dx,dy)||1;
      for(var s=-1;s<2;s+=2)v.push(P[q*3]/32,P[q*3+1]/32,-dy/L*s,dx/L*s,P[q*3+2]/8,K[q*3]/255,K[q*3+1]/255,K[q*3+2]/4,s,from);
      if(i)ix.push(2*q-2,2*q-1,2*q,2*q-1,2*q,2*q+1)}
    k+=n}
  var p=g.createProgram();[[g.VERTEX_SHADER,VERTEX],[g.FRAGMENT_SHADER,FRAGMENT]].forEach(function(s){var o=g.createShader(s[0]);g.shaderSource(o,s[1]);g.compileShader(o);g.attachShader(p,o)});
  ['a','b','c'].forEach(function(a,i){g.bindAttribLocation(p,i,a)});g.linkProgram(p);
  if(!g.getProgramParameter(p,g.LINK_STATUS)){say('gone');return}
  g.useProgram(p);g.bindBuffer(g.ARRAY_BUFFER,g.createBuffer());g.bufferData(g.ARRAY_BUFFER,new Float32Array(v),g.STATIC_DRAW);
  g.bindBuffer(g.ELEMENT_ARRAY_BUFFER,g.createBuffer());g.bufferData(g.ELEMENT_ARRAY_BUFFER,new Uint16Array(ix),g.STATIC_DRAW);
  [[0,4,0],[1,4,16],[2,2,32]].forEach(function(a){g.enableVertexAttribArray(a[0]);g.vertexAttribPointer(a[0],a[1],g.FLOAT,false,40,a[2])});
  g.enable(g.BLEND);g.blendFunc(g.ONE,g.ONE_MINUS_SRC_ALPHA);
  var at=function(n){return g.getUniformLocation(p,n)},uT=at('t');
  function size(){var d=Math.min(window.devicePixelRatio||1,3),w=innerWidth,h=innerHeight;cv.width=Math.round(w*d);cv.height=Math.round(h*d);
    g.viewport(0,0,cv.width,cv.height);g.uniform4f(at('view'),320-w/2/LOOK.scale,0,w/LOOK.scale,h/LOOK.scale);g.uniform1f(at('px'),LOOK.scale*d);g.uniform1f(at('ink'),LOOK.ink)}
  function draw(){g.clearColor(LOOK.page,LOOK.page,LOOK.page,1);g.clear(g.COLOR_BUFFER_BIT);g.uniform1f(uT,t);g.drawElements(g.TRIANGLES,ix.length,g.UNSIGNED_SHORT,0)}
  // 30 frames a second: the current is slow, and it saves about a third of the work.
  // It slows to its rest. A phone that takes too long for many frames in a row goes back to the still picture, as the lines would slow its taps too.
  function frame(now){var ms=now-last,left=(until-now)/1000;if(ms<25){asked=requestAnimationFrame(frame);return}
    slow=ms>80?slow+1:0;last=now;if(slow>12){say('gone');return}if(left<=0){asked=0;return}
    speed=Math.min(1,speed+ms/1000,left/1.5);t+=Math.min(.05,ms/1000)*speed;draw();asked=requestAnimationFrame(frame)}
  window.orcaMove=function(seconds){var now=performance.now();until=now+seconds*1000;
    if(!seconds){cancelAnimationFrame(asked);asked=speed=0}else if(!asked){last=now;slow=0;asked=requestAnimationFrame(frame)}};
  size();draw();addEventListener('resize',function(){size();draw()});
  cv.addEventListener('webglcontextlost',function(){say('gone')});say('drawn')}
if(g)start();else say('gone');
`

/** 0 to 1. */
const greyOf = (color: string) => Number.parseInt(color.slice(1, 3), 16) / 255

export function logoLinesHtml({ ink, page, scale }: LogoLinesLook): string {
  const look = { ink: greyOf(ink), page: greyOf(page), scale, at: STILL_AT_S }
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no"><style>html,body{margin:0;height:100%;overflow:hidden;background:${page}}canvas{display:block;width:100%;height:100%}</style><canvas id="c"></canvas><script>const LOOK=${JSON.stringify(look)},FLOW=${JSON.stringify(LOGO_LINES_FLOW)},VERTEX=${JSON.stringify(VERTEX)},FRAGMENT=${JSON.stringify(FRAGMENT)};${PROGRAM}</script>`
}
