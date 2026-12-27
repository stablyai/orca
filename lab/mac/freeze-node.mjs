// SCRATCH: makes a Node server spin forever, through its own debugger. node freeze-node.mjs <pid>
const pid = Number(process.argv[2])
// 0 or a negative number would signal a whole process group.
if (!Number.isInteger(pid) || pid < 2) {
  throw new Error(`not a process: ${process.argv[2]}`)
}
process.kill(pid, 'SIGUSR1')
let page
for (let i = 0; i < 50 && !page; i++) {
  await new Promise((r) => setTimeout(r, 200))
  page = await fetch('http://127.0.0.1:9229/json').then(
    (r) => r.json(),
    () => null
  )
}
const ws = new WebSocket(page[0].webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
ws.send(
  JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: { expression: 'setTimeout(() => { for (;;) {} }, 500)' }
  })
)
await new Promise((r) => (ws.onmessage = r))
console.log('froze', process.argv[2])
process.exit(0)
