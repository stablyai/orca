// LAB ONLY. The daemon's heap before and after a forced collection.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const inspectDaemon = async (pid, usage) => {
  process.kill(pid, 'SIGUSR1')
  let list
  for (let i = 0; i < 50 && !list; i++) {
    await sleep(100)
    list = await fetch('http://127.0.0.1:9229/json/list').then(
      (q) => q.json(),
      () => null
    )
  }
  const ws = new WebSocket(list[0].webSocketDebuggerUrl)
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)))
  let id = 0
  const wait = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    wait.get(m.id)?.(m)
    wait.delete(m.id)
  }
  const call = (method, params = {}) =>
    new Promise((ok) => {
      wait.set(++id, ok)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const heap = async () =>
    JSON.parse(
      (
        await call('Runtime.evaluate', {
          returnByValue: true,
          expression: `(() => { const v = process.getBuiltinModule('v8'), h = v.getHeapStatistics(); return JSON.stringify({ pid: process.pid, used: h.used_heap_size, total: h.total_heap_size, ext: h.external_memory, malloc: h.malloced_memory, buffers: process.memoryUsage().arrayBuffers, spaces: Object.fromEntries(v.getHeapSpaceStatistics().map((q) => [q.space_name, [q.space_used_size, q.space_size]])) }) })()`
        })
      ).result.result.value
    )
  const before = await heap()
  await call('HeapProfiler.enable')
  for (let i = 0; i < 3; i++) {
    await call('HeapProfiler.collectGarbage')
  }
  await sleep(500)
  const collected = usage(pid),
    after = await heap()
  if (before.pid !== pid) {
    throw new Error('inspected another process')
  }
  await call('Runtime.evaluate', { expression: 'setTimeout(() => process._debugEnd(), 50)' })
  ws.close()
  for (let i = 0; i < 50; i++) {
    await sleep(100)
    if (
      !(await fetch('http://127.0.0.1:9229/json/list').then(
        () => 1,
        () => 0
      ))
    ) {
      break
    }
  }
  return { before, collected, after }
}
