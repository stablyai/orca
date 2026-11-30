// DIAGNOSTIC ONLY (never merged): at each soak checkpoint, heap snapshots of main, the window and the biggest
// Node child, plus per-process memory, into $FLEET_GATE_SOAK_DIAG.
import fs from 'node:fs'
import path from 'node:path'

const SNAP_AT = new Set(['10 chats', '15 min', 'end'])

function smaps(pid) {
  try {
    const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')
    const kb = (f) => Number(new RegExp(`^${f}:\\s+(\\d+)`, 'm').exec(rollup)?.[1] ?? 0)
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').slice(0, 300)
    // Main's mappings by kind: [heap] (brk), anonymous mmap, file-backed.
    const kinds = {}
    let current = null
    for (const line of fs.readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')) {
      const head = /^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \S+\s*(.*)$/.exec(line)
      if (head) {
        const name = head[1] || '[anon]'
        current = name.startsWith('/') ? (name.includes('.so') ? 'so' : 'file') : name
        continue
      }
      const pss = /^Pss:\s+(\d+)/.exec(line)
      if (pss && current) {
        kinds[current] = (kinds[current] ?? 0) + Number(pss[1])
      }
    }
    return {
      pid,
      cmd,
      pssKb: kb('Pss'),
      anonKb: kb('Anonymous'),
      rssKb: kb('Rss'),
      kinds: Object.fromEntries(
        Object.entries(kinds)
          .filter(([, v]) => v > 1024)
          .map(([k, v]) => [k, Math.round(v / 1024)])
      )
    }
  } catch (error) {
    return { pid, error: String(error?.code ?? error) }
  }
}

async function cdpSnapshot(send, on, file) {
  const fd = fs.openSync(file, 'w')
  const off = on('HeapProfiler.addHeapSnapshotChunk', (params) => fs.writeSync(fd, params.chunk))
  try {
    await send('HeapProfiler.collectGarbage')
    await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  } finally {
    off()
    fs.closeSync(fd)
  }
}

async function nodeChildSnapshot(pid, file) {
  process._debugProcess(pid)
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  const list = await (await fetch('http://127.0.0.1:9229/json/list')).json()
  const ws = new WebSocket(list[0].webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  const handlers = new Map()
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.method) {
      handlers.get(message.method)?.(message.params)
    } else if (pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  }
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const at = ++id
      pending.set(at, resolve)
      ws.send(JSON.stringify({ id: at, method, params }))
    })
  try {
    const who = await send('Runtime.evaluate', {
      expression: 'JSON.stringify({pid:process.pid,mem:process.memoryUsage()})',
      returnByValue: true
    })
    const info = JSON.parse(who.result?.result?.value ?? 'null')
    if (info?.pid !== pid) {
      return { skipped: `inspector on 9229 is pid ${String(info?.pid)}` }
    }
    await send('HeapProfiler.enable')
    await cdpSnapshot(
      send,
      (method, handler) => {
        handlers.set(method, handler)
        return () => handlers.delete(method)
      },
      file
    )
    return info
  } finally {
    ws.close()
  }
}

export async function soakDiag({ app, page, census, name }) {
  const dir = process.env.FLEET_GATE_SOAK_DIAG
  if (!dir) {
    return
  }
  const tag = name.replace(/\W+/g, '-')
  fs.mkdirSync(dir, { recursive: true })
  const out = { name, at: new Date().toISOString() }
  const state = await app.evaluate(({ app: electronApp }) => ({
    mainPid: process.pid,
    home: process.env.HOME ?? '',
    metrics: electronApp.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type })),
    mem: process.memoryUsage(),
    heap: process.getBuiltinModule?.('v8')?.getHeapSpaceStatistics?.()
  }))
  out.main = { mem: state.mem, heapSpaces: state.heap }
  let found = []
  try {
    found = census ? census.discover({ ...state, listed: new Set(state.metrics.map((m) => m.pid)), providerExe: '' }) : []
  } catch (error) {
    out.censusError = String(error)
  }
  out.procs = [
    ...state.metrics.map((m) => ({ type: m.type, ...smaps(m.pid) })),
    ...found.map((f) => ({ type: f.type, ...smaps(f.pid) }))
  ]
  const cdp = await page.context().newCDPSession(page)
  try {
    out.renderer = {
      dom: await cdp.send('Memory.getDOMCounters').catch(() => null),
      heap: await page.evaluate(() => ({
        used: performance.memory?.usedJSHeapSize,
        total: performance.memory?.totalJSHeapSize
      }))
    }
    if (SNAP_AT.has(name)) {
      await cdpSnapshot(
        (method, params) => cdp.send(method, params),
        (method, handler) => {
          cdp.on(method, handler)
          return () => cdp.off(method, handler)
        },
        path.join(dir, `renderer-${tag}.heapsnapshot`)
      )
    }
  } finally {
    await cdp.detach().catch(() => {})
  }
  if (SNAP_AT.has(name)) {
    out.mainSnapshot = await app
      .evaluate((_electron, file) => {
        const v8 = process.getBuiltinModule('v8')
        globalThis.gc?.()
        return v8.writeHeapSnapshot(file)
      }, path.join(dir, `main-${tag}.heapsnapshot`))
      .catch((error) => String(error))
    const node = out.procs
      .filter((p) => p.type === 'Node' && p.pssKb)
      .sort((a, b) => b.pssKb - a.pssKb)[0]
    if (node) {
      out.nodeSnapshot = await nodeChildSnapshot(
        node.pid,
        path.join(dir, `node-${tag}.heapsnapshot`)
      ).catch((error) => String(error))
    }
  }
  fs.appendFileSync(path.join(dir, 'diag.jsonl'), `${JSON.stringify(out)}\n`)
  console.log(
    `[soak-diag] ${name}: ${out.procs
      .filter((p) => p.pssKb > 20 * 1024)
      .map((p) => `${p.type}/${p.pid} ${Math.round(p.pssKb / 1024)}MB ${JSON.stringify(p.kinds)} ${p.cmd?.slice(0, 120)}`)
      .join(' | ')}`
  )
}
