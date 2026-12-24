// cdp.mjs eval|main <port> (body on stdin) | shot <port> <file>
import { readFileSync, writeFileSync } from 'node:fs'
const [, , op, port, file] = process.argv
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const t = op === 'main' ? list[0] : list.find((x) => x.type === 'page' && /index\.html/.test(x.url))
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let n = 0
const waits = new Map()
ws.onmessage = (m) => { const d = JSON.parse(m.data); waits.get(d.id)?.(d) }
const send = (method, params = {}) => new Promise((r) => { waits.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })) })
setTimeout(() => { console.log('CDP_TIMEOUT'); process.exit(3) }, 300000)
if (op === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log(`shot ${file.split('\\').pop()}`)
} else {
  const body = readFileSync(0, 'utf8')
  const pre = op === 'main' ? 'const require=process.mainModule?.require??globalThis.require;' : 'const S=window.__store;const g=()=>S.getState();const zz=n=>new Promise(r=>setTimeout(r,n));'
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${pre}try{${body}}catch(e){return 'ERR '+String(e?.stack||e).slice(0,900)}})()`, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true })
  const v = r.result?.result?.value ?? r.result ?? r
  console.log(typeof v === 'string' ? v : JSON.stringify(v))
}
process.exit(0)
