// LAB ONLY. What the running terminal service holds for each terminal, read from its memory through Node's own debugger. It sends the service no
// request, so nothing is taken, counted or cleared, and it needs no change to the build.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PORT = 9229
async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      const [target] = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const ws = new WebSocket(target.webSocketDebuggerUrl)
      await new Promise((ok, no) => {
        ws.onopen = ok
        ws.onerror = no
      })
      return ws
    } catch {
      await sleep(100)
    }
  }
  throw new Error('the service opened no debugger')
}
/** `whole` also returns the kept output itself; only for output this lab produced. */
export async function serviceState(pid, whole = false) {
  if (await fetch(`http://127.0.0.1:${PORT}/json/list`).catch(() => null)) {
    throw new Error('another debugger is already open')
  }
  // The same on every system: SIGUSR1 where there are signals, a remote thread on Windows.
  process._debugProcess(pid)
  const ws = await connect(),
    waiting = new Map()
  let id = 0
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    waiting.get(d.id)?.(d)
    waiting.delete(d.id)
  }
  const call = async (method, params = {}) => {
    const d = await new Promise((ok, no) => {
      const n = ++id
      waiting.set(n, ok)
      setTimeout(() => no(new Error(`no answer to ${method}`)), 120000).unref()
      ws.send(JSON.stringify({ id: n, method, params }))
    })
    const wrong = d.error ?? d.result.exceptionDetails
    if (wrong) {
      throw new Error(`${method}: ${JSON.stringify(wrong).slice(0, 400)}`)
    }
    return d.result
  }
  try {
    const own = await call('Runtime.evaluate', { expression: 'process.pid', returnByValue: true })
    if (own.result.value !== pid) {
      throw new Error(`the debugger is of ${own.result.value}, not ${pid}`)
    }
    const proto = await call('Runtime.evaluate', { expression: 'Map.prototype' })
    const { objects } = await call('Runtime.queryObjects', {
      prototypeObjectId: proto.result.objectId
    })
    const read = function (all) {
      const found = new Map()
      for (const map of this) {
        for (const s of map.values()) {
          const b = s?.output?.pendingOutput
          if (typeof s?.sessionId === 'string' && typeof b?.overflowed === 'boolean') {
            const part = (p) => p && { chars: p.bytes, base: p.base !== null }
            found.set(s.sessionId, {
              session: s.sessionId,
              shell: s.pid ?? null,
              alive: s.isAlive,
              overflowed: b.overflowed,
              seq: b.seq,
              older: part(b.older),
              newest: part(b.newest),
              ...(all
                ? {
                    parts: [b.older, b.newest].map((p) => p && { base: p.base, records: p.records })
                  }
                : {})
            })
          }
        }
      }
      return [...found.values()]
    }
    const got = await call('Runtime.callFunctionOn', {
      objectId: objects.objectId,
      functionDeclaration: String(read),
      arguments: [{ value: whole }],
      returnByValue: true
    })
    // After the collection that the look itself causes, so this is what is really held.
    const memory = await call('Runtime.evaluate', {
      expression: 'process.memoryUsage()',
      returnByValue: true
    })
    return Object.assign(
      got.result.value.filter((s) => s.alive),
      { memory: memory.result.value }
    )
  } finally {
    // Closed from inside, a moment later, so the next look can open it again.
    await call('Runtime.evaluate', {
      expression: "setTimeout(() => process.getBuiltinModule('node:inspector').close(), 50); 0"
    }).catch(() => {})
    ws.close()
    await sleep(400)
  }
}
