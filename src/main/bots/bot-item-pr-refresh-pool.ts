// Coalesces in-flight live PR refreshes with bounded concurrency, pending cap, abort, and disposal.
export type LivePrCheckResult = {
  ref: string
  number: number
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  title: string | null
}
export type LivePrRefresher = (
  ref: string,
  signal?: AbortSignal
) => Promise<LivePrCheckResult | null>

const PR_CONCURRENCY = 3
const PR_MAX_PENDING = 24

type Entry = {
  key: string
  ref: string
  started: boolean
  settled: boolean
  consumers: number
  controller: AbortController
  promise: Promise<LivePrCheckResult | null>
  resolve: (v: LivePrCheckResult | null) => void
}
type Pool = { inFlight: Map<string, Entry>; active: number; queue: Entry[]; disposed: boolean }
const pools = new WeakMap<LivePrRefresher, Pool>()

async function runSlot(pool: Pool, refreshPr: LivePrRefresher, first: Entry): Promise<void> {
  let cur: Entry | undefined = first
  while (cur) {
    cur.started = true
    let value: LivePrCheckResult | null = null
    try {
      value = await refreshPr(cur.ref, cur.controller.signal)
    } catch {
      value = null
    }
    cur.settled = true
    if (pool.inFlight.get(cur.key) === cur) {
      pool.inFlight.delete(cur.key)
    }
    cur.resolve(value)
    do {
      cur = pool.queue.shift()
    } while (cur?.settled)
  }
  pool.active -= 1
}

function subscribe(
  pool: Pool,
  entry: Entry,
  signal?: AbortSignal
): Promise<LivePrCheckResult | null> {
  entry.consumers += 1
  if (!signal) {
    return entry.promise.finally(() => {
      entry.consumers -= 1
    })
  }
  return new Promise((resolve) => {
    let done = false
    const onAbort = (): void => finish(null, true)
    const finish = (value: LivePrCheckResult | null, aborted: boolean): void => {
      if (done) {
        return
      }
      done = true
      signal.removeEventListener('abort', onAbort)
      entry.consumers -= 1
      if (aborted && entry.consumers === 0 && !entry.settled) {
        if (pool.inFlight.get(entry.key) === entry) {
          pool.inFlight.delete(entry.key)
        }
        if (entry.started) {
          entry.controller.abort()
        } else {
          pool.queue = pool.queue.filter((item) => item !== entry)
          entry.settled = true
          entry.resolve(null)
        }
      }
      resolve(value)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void entry.promise.then((value) => finish(value, false))
  })
}

/** Retires queued and active PR refreshes for a disposed runtime pool. */
export function disposePrRefreshPool(refreshPr: LivePrRefresher): void {
  const pool = pools.get(refreshPr)
  if (!pool) {
    return
  }
  pool.disposed = true
  for (const e of pool.queue.splice(0)) {
    e.settled = true
    e.resolve(null)
  }
  for (const e of pool.inFlight.values()) {
    e.controller.abort()
  }
  pool.inFlight.clear()
}

export function runCoalescedPrRefresh(
  refreshPr: LivePrRefresher,
  ref: string,
  signal?: AbortSignal
): Promise<LivePrCheckResult | null> {
  if (signal?.aborted) {
    return Promise.resolve(null)
  }
  let pool = pools.get(refreshPr)
  if (!pool) {
    pool = { inFlight: new Map(), active: 0, queue: [], disposed: false }
    pools.set(refreshPr, pool)
  }
  if (pool.disposed) {
    return Promise.resolve(null)
  }
  const key = ref.toLowerCase()
  let entry = pool.inFlight.get(key)
  if (!entry) {
    if (pool.active >= PR_CONCURRENCY && pool.queue.length >= PR_MAX_PENDING) {
      return Promise.resolve(null)
    }
    const { promise, resolve } = Promise.withResolvers<LivePrCheckResult | null>()
    entry = {
      key,
      ref,
      started: false,
      settled: false,
      consumers: 0,
      controller: new AbortController(),
      promise,
      resolve
    }
    pool.inFlight.set(key, entry)
    if (pool.active < PR_CONCURRENCY) {
      pool.active += 1
      void runSlot(pool, refreshPr, entry)
    } else {
      pool.queue.push(entry)
    }
  }
  return subscribe(pool, entry, signal)
}
