/* LAB ONLY, never merged: each isolate answers the lab's questions about its memory. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { threadId, threadName } from 'node:worker_threads'

const DIR = '/tmp/orca-mem'
type Native = {
  info: (path: string) => void
  trim: () => number
  sqlite: () => number
  count: () => number
}

function collect(): void {
  const bun = (globalThis as { Bun?: { gc: (sync: boolean) => void; shrink?: () => void } }).Bun
  if (bun) {
    bun.gc(true)
    return
  }
  const v8 = process.getBuiltinModule('node:v8')
  v8.setFlagsFromString('--expose-gc')
  const gc = process.getBuiltinModule('node:vm').runInNewContext('gc') as () => void
  gc()
  gc()
}

function heaps(): unknown {
  if (process.versions.bun) {
    const jsc = process.getBuiltinModule('bun:jsc' as never) as unknown as {
      heapStats: () => object
      memoryUsage: () => object
    }
    return { jsc: jsc.heapStats(), mem: jsc.memoryUsage() }
  }
  const v8 = process.getBuiltinModule('node:v8')
  return {
    heap: v8.getHeapStatistics(),
    spaces: v8.getHeapSpaceStatistics(),
    code: v8.getHeapCodeStatistics()
  }
}

let native: Native | null | undefined
function addon(): Native | null {
  if (native === undefined) {
    try {
      native = createRequire(`${DIR}/x.js`)(`${DIR}/mem.node`) as Native
    } catch {
      native = null
    }
  }
  return native
}

if (threadId === 0 && process.platform === 'linux' && existsSync(`${DIR}/sqlite`)) {
  addon()?.count()
}

export function startLabMemoryProbe(role: string): void {
  if (process.platform !== 'linux' || process.versions.electron) {
    return
  }
  let seen = ''
  setInterval(() => {
    if (!existsSync(`${DIR}/ask`)) {
      return
    }
    const ask = readFileSync(`${DIR}/ask`, 'utf8').trim()
    const [n, what, only] = ask.split(' ')
    if (ask === seen || !n || (only && Number(only) !== process.pid)) {
      return
    }
    seen = ask
    const at = `${DIR}/${n}.${process.pid}.${threadId}`
    let trimmed: number | undefined
    if (what === 'gc') {
      collect()
    } else if (what === 'trim' && threadId === 0) {
      trimmed = addon()?.trim()
      ;(globalThis as { Bun?: { shrink?: () => void } }).Bun?.shrink?.()
    } else if (what === 'snapshot' && threadId === 0 && !process.versions.bun) {
      process.getBuiltinModule('node:v8').writeHeapSnapshot(`${at}.heapsnapshot`)
    }
    const main = threadId === 0
    if (main) {
      addon()?.info(`${at}.xml`)
    }
    writeFileSync(
      `${at}.json`,
      JSON.stringify({
        role,
        name: threadName,
        pid: process.pid,
        threadId,
        what,
        trimmed,
        memory: process.memoryUsage(),
        heaps: heaps(),
        sqlite: main ? (addon()?.sqlite() ?? null) : undefined
      })
    )
  }, 1000).unref()
}
