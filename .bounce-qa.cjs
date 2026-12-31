'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const wait = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plinko-return-'));
  const proc = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+dir,'about:blank'
  ], {stdio:['ignore','ignore','pipe'],windowsHide:true});
  let ws;
  try {
    const port = await new Promise((resolve,reject)=>{
      let log = '';
      const timeout = setTimeout(()=>reject(Error('CDP startup timeout: '+log.slice(-400))),15000);
      proc.stderr.on('data', chunk => {log+=chunk.toString();const match=log.match(/DevTools listening on ws:\/\/[^:]+:(\d+)/);if(match){clearTimeout(timeout);resolve(+match[1])}});
      proc.on('error',reject);proc.on('exit',code=>reject(Error('Chrome exit '+code)));
    });
    const page=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page');
    ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
    let seq=0;const pending=new Map(),errors=[];
    ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const [r,j]=pending.get(m.id);pending.delete(m.id);m.error?j(Error(m.error.message)):r(m.result)}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)};
    const cmd=(method,params={})=>new Promise((r,j)=>{pending.set(++seq,[r,j]);ws.send(JSON.stringify({id:seq,method,params}))});
    async function ev(expression){const r=await cmd('Runtime.evaluate',{expression,userGesture:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
    await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Network.enable');
    await cmd('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await cmd('Page.addScriptToEvaluateOnNewDocument',{source:`
      window.requestAnimationFrame=fn=>{window.frameCb=fn;return 1};window.testTime=3;
      window.el=id=>document.getElementById(id); window.ready=()=>!el('drop').disabled&&!el('plunger').disabled&&el('result').hidden;
      const fill=CanvasRenderingContext2D.prototype.fillRect;
      CanvasRenderingContext2D.prototype.fillRect=function(x,y,w,h){
        if(this.canvas.id==='board'){
          if(this.fillStyle==='#884320'){window.ballTop=Math.min(ballTop,y);window.ballBottom=Math.max(ballBottom,y+h)}
          if(this.fillStyle==='#6c472f')window.ramTop=y;
        }
        return fill.call(this,x,y,w,h);
      };
      window.advance=(n=1)=>{while(n-->0){window.ballBottom=-Infinity;window.ballTop=Infinity;window.ramTop=null;frameCb(testTime+=1000/60+1e-7)}};
      window.recordWeak=()=>{const values=[];for(let i=0;i<660;i++){advance();values.push({h:seat-ballBottom,cap:ramTop-seat,ready:ready()});if(i>4&&ready())return values;if(!el('result').hidden)throw Error('Sample unexpectedly escaped rail')}throw Error('Failed to settle in 11 s')};
    `});
    await cmd('Page.navigate',{url:pathToFileURL(path.resolve('index.html')).href});
    for(let i=0;i<80&&!await ev("!!window.frameCb");i++)await wait(60);
    assert.ok(await ev("!!window.frameCb"),'Loaded app: '+errors.join(' | '));
    await ev("advance(2);window.seat=ballBottom;el('board').focus()");assert.ok(await ev('Number.isFinite(seat)&&ramTop===seat'),'Seat and ball contact located');
    async function shot(ticks){
      await ev("el('board').focus({preventScroll:true})");
      const input={key:' ',code:'Space',windowsVirtualKeyCode:32,nativeVirtualKeyCode:32};
      await cmd('Input.dispatchKeyEvent',{type:'keyDown',...input});await ev('advance('+ticks+')');
      await cmd('Input.dispatchKeyEvent',{type:'keyUp',...input});
    }
    const summaries=[];
    for(const ticks of [6,15,24,30]){
      await shot(ticks);const frames=await ev('recordWeak()');
      const apex=frames.reduce((best,p,i)=>p.h>frames[best].h?i:best,0);
      const firstReturn=frames.findIndex((p,i)=>i>apex&&p.h<=0);assert.ok(firstReturn>=0);
      const tail=frames.slice(firstReturn),peaks=[];let peak=0;
      for(const f of tail){if(f.h>0)peak=Math.max(peak,f.h);else if(peak){peaks.push(peak);peak=0}}
      const deep=tail.filter(f=>f.cap>1);const contactError=deep.length?Math.max(...deep.map(f=>Math.abs(f.h+f.cap))):0;
      assert.equal(tail.at(-1).h,0);assert.equal(tail.at(-1).cap,0);assert.ok(tail.at(-1).ready);
      assert.ok(tail.slice(0,-1).every(f=>!f.ready),'no second launch during rebound');
      assert.ok(peak===0&&peaks.length<=3&&peaks.every((v,i)=>i===0||v<peaks[i-1]),'peaks decay');
      assert.ok(tail.length<=88,'spring response remains brief after impact');
      assert.ok(contactError<=2,'spring pad follows seated ball');
      summaries.push({pull:ticks/60,drop:frames[apex].h,peaks,ms:Math.round(tail.length*1000/60),compression:Math.max(...tail.map(f=>f.cap)),contactError});
    }
    console.log(JSON.stringify(summaries));
    for(let i=1;i<summaries.length;i++)assert.ok((summaries[i].peaks[0]||0)>(summaries[i-1].peaks[0]||0),'higher descent, higher first rebound');
    assert.ok(summaries.at(-1).peaks.length>=2,'clear secondary hop on a high drop');
    await shot(28);
    await ev(`(()=>{let departed=false,landed=false;for(let i=0;i<500;i++){advance();const h=seat-ballBottom;departed ||= h>30;landed ||= departed&&h<=0;if(landed&&h>2){el('reset').click();advance(180);return}}throw Error('no rebound to interrupt')})()`);
    assert.ok(await ev("ready()&&ramTop===seat&&ballBottom===seat&&el('status').textContent==='准备发射'"),'reset interrupts rebound');
    await shot(54);await ev("(()=>{for(let i=0;i<1800;i++){advance();if(!el('result').hidden)return}throw Error('normal launch failed')})()");
    await ev("el('replay').click();advance(900)");assert.ok(await ev('ready()&&ballBottom===seat&&ramTop===seat'),'manual replay waits 15 s');
    assert.deepEqual(errors,[]);console.log('PASS weak return, graduated damped hops, interrupted bounce, full launch and manual replay');
  } finally {if(ws)ws.close();proc.kill()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
