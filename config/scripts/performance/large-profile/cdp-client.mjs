// Minimal zero-dependency CDP and Node Inspector client built on Node 24 WebSocket.
import fs from 'node:fs'
import path from 'node:path'

const DEFAULT_TIMEOUT_MS = 30_000

export async function fetchJsonTargets(port, { timeoutMs = 5_000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json`, { signal: controller.signal })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from port ${port}`)
    }
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

export async function waitForTarget(port, predicate, { timeoutMs = 60_000, pollMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const targets = await fetchJsonTargets(port, { timeoutMs: 2_000 })
      const match = targets.find(predicate)
      if (match && match.webSocketDebuggerUrl) {
        return match
      }
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  throw new Error(
    `Timed out waiting for target on port ${port}${lastError ? `: ${lastError.message}` : ''}`
  )
}

export class CdpClient {
  #ws
  #nextId = 1
  #pending = new Map()
  #listeners = new Map()
  #closed = false

  constructor(ws) {
    this.#ws = ws
    ws.addEventListener('message', (event) => {
      let msg
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (typeof msg.id === 'number') {
        const entry = this.#pending.get(msg.id)
        if (!entry) {
          return
        }
        this.#pending.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.error) {
          entry.reject(
            new Error(`${entry.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`)
          )
        } else {
          entry.resolve(msg.result)
        }
        return
      }
      if (typeof msg.method === 'string') {
        const handlers = this.#listeners.get(msg.method)
        if (handlers) {
          for (const handler of handlers) {
            handler(msg.params)
          }
        }
      }
    })
    ws.addEventListener('close', () => {
      this.#closed = true
      for (const [, entry] of this.#pending) {
        clearTimeout(entry.timer)
        entry.reject(new Error(`WebSocket closed while waiting for ${entry.method}`))
      }
      this.#pending.clear()
    })
  }

  static async connect(wsUrl, { timeoutMs = 15_000 } = {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        try {
          ws.close()
        } catch {}
        reject(new Error(`Timed out connecting to ${wsUrl}`))
      }, timeoutMs)
      timer.unref?.()
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          resolve(new CdpClient(ws))
        },
        { once: true }
      )
      ws.addEventListener(
        'error',
        (event) => {
          clearTimeout(timer)
          reject(new Error(`WebSocket error on ${wsUrl}: ${event?.message ?? 'connection failed'}`))
        },
        { once: true }
      )
    })
  }

  on(method, handler) {
    let set = this.#listeners.get(method)
    if (!set) {
      set = new Set()
      this.#listeners.set(method, set)
    }
    set.add(handler)
    return () => set.delete(handler)
  }

  send(method, params = {}, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (this.#closed) {
      return Promise.reject(new Error(`Cannot send ${method}: WebSocket closed`))
    }
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`CDP call timed out after ${timeoutMs}ms: ${method}`))
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(id, { method, resolve, reject, timer })
      this.#ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evalJson(expression, { awaitPromise = true, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const response = await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise,
        returnByValue: true
      },
      { timeoutMs }
    )
    if (response.exceptionDetails) {
      const desc =
        response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        'Evaluation failed'
      throw new Error(desc)
    }
    return response.result?.value
  }

  async startCpuProfile(samplingIntervalUs = 500) {
    await this.send('Profiler.enable')
    await this.send('Profiler.setSamplingInterval', { interval: samplingIntervalUs })
    await this.send('Profiler.start')
  }

  async stopCpuProfile() {
    const { profile } = await this.send('Profiler.stop', {}, { timeoutMs: 60_000 })
    await this.send('Profiler.disable').catch(() => {})
    return profile
  }

  close() {
    if (this.#closed) {
      return
    }
    this.#closed = true
    try {
      this.#ws.close()
    } catch {}
  }
}

/** Summarizes a V8 CPUProfile into self-time and total-time top functions (in ms). */
export function summarizeCpuProfile(profile, { topN = 20, dropIdle = true } = {}) {
  if (!profile?.nodes?.length || !profile?.samples?.length) {
    return { totalMs: 0, activeMs: 0, idleMs: 0, gcMs: 0, topSelf: [], topTotal: [] }
  }
  const nodeById = new Map()
  const parentById = new Map()
  for (const node of profile.nodes) {
    nodeById.set(node.id, node)
    if (Array.isArray(node.children)) {
      for (const childId of node.children) {
        parentById.set(childId, node.id)
      }
    }
  }
  const deltas = profile.timeDeltas ?? []
  const samples = profile.samples
  const selfUs = new Map()
  const totalUs = new Map()
  let totalAllUs = 0
  let idleAllUs = 0
  let gcAllUs = 0

  const labelOf = (node) => {
    const cf = node.callFrame ?? {}
    const fn = cf.functionName || '(anonymous)'
    const rawUrl = cf.url || ''
    const file = rawUrl ? path.basename(rawUrl.replace(/^file:\/\//, '')) : ''
    const loc = file ? `${file}:${(cf.lineNumber ?? 0) + 1}:${(cf.columnNumber ?? 0) + 1}` : ''
    return loc ? `${fn} (${loc})` : fn
  }

  // Skip timeDeltas[0] (Profiler.start lead-in before samples[0]); attribute deltas[i] to samples[i - 1].
  for (let i = 1; i < samples.length; i += 1) {
    const dt = Math.max(0, deltas[i] ?? 0)
    totalAllUs += dt
    const leaf = nodeById.get(samples[i - 1])
    if (!leaf) {
      continue
    }
    const leafName = leaf.callFrame?.functionName ?? ''
    if (leafName === '(idle)') {
      idleAllUs += dt
      if (dropIdle) {
        continue
      }
    }
    if (leafName === '(garbage collector)') {
      gcAllUs += dt
    }
    const leafLabel = labelOf(leaf)
    selfUs.set(leafLabel, (selfUs.get(leafLabel) ?? 0) + dt)

    const seenInStack = new Set()
    let cur = leaf
    while (cur) {
      const name = cur.callFrame?.functionName ?? ''
      if (name !== '(root)' && name !== '(idle)') {
        const label = labelOf(cur)
        if (!seenInStack.has(label)) {
          seenInStack.add(label)
          totalUs.set(label, (totalUs.get(label) ?? 0) + dt)
        }
      }
      const pid = parentById.get(cur.id)
      cur = pid !== undefined ? nodeById.get(pid) : undefined
    }
  }

  const activeAllUs = Math.max(0, totalAllUs - idleAllUs)
  const format = (map) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([fn, us]) => ({
        fn,
        ms: Math.round((us / 1_000) * 10) / 10,
        pctActive: activeAllUs > 0 ? Math.round((us / activeAllUs) * 1000) / 10 : 0
      }))

  return {
    totalMs: Math.round(totalAllUs / 1_000),
    activeMs: Math.round(activeAllUs / 1_000),
    idleMs: Math.round(idleAllUs / 1_000),
    gcMs: Math.round(gcAllUs / 1_000),
    busyPct: totalAllUs > 0 ? Math.round((activeAllUs / totalAllUs) * 1000) / 10 : 0,
    topSelf: format(selfUs),
    topTotal: format(totalUs)
  }
}

export function writeCpuProfile(filePath, profile) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(profile))
}
