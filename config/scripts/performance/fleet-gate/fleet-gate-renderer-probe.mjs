// Renderer counters over CDP: store publications, subscriber wakeups, no-op publications, long tasks, heap.

function installPageCounters() {
  if (globalThis.__fleetGateRenderer) {
    return
  }
  const state = {
    pubs: 0,
    wakeups: 0,
    noop: 0,
    longN: 0,
    longMs: 0,
    longMax: 0,
    framesOver50: 0,
    frameCount: 0
  }
  let typingEcho = null
  const ptyFor = ({ worktreeId, tabId, ptyId }) => {
    const state = window.__store.getState()
    const layout = state.terminalLayoutsByTabId?.[tabId]
    const tab = state.tabsByWorktree?.[worktreeId]?.find((t) => t.id === tabId)
    return (
      ptyId ??
      layout?.ptyIdsByLeafId?.[layout.activeLeafId] ??
      Object.values(layout?.ptyIdsByLeafId ?? {})[0] ??
      state.ptyIdsByTabId?.[tabId]?.[0] ??
      tab?.ptyId
    )
  }
  let frameRafId = null
  let trackingFrames = false
  let loafObserver = null
  const supportsLoaf =
    typeof PerformanceObserver !== 'undefined' &&
    Array.isArray(PerformanceObserver.supportedEntryTypes) &&
    PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')
  const stopFrames = () => {
    trackingFrames = false
    if (frameRafId !== null) {
      cancelAnimationFrame(frameRafId)
      frameRafId = null
    }
    if (loafObserver) {
      loafObserver.disconnect()
      loafObserver = null
    }
  }
  const startFrames = () => {
    stopFrames()
    trackingFrames = true
    if (supportsLoaf) {
      loafObserver = new PerformanceObserver((list) => {
        if (!trackingFrames) {
          return
        }
        for (const entry of list.getEntries()) {
          if (entry.duration > 50) {
            state.framesOver50 += 1
          }
        }
      })
      loafObserver.observe({ type: 'long-animation-frame', buffered: false })
    }
    const tick = () => {
      state.frameCount += 1
      frameRafId = requestAnimationFrame(tick)
    }
    frameRafId = requestAnimationFrame(tick)
  }
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      state.longN += 1
      state.longMs += entry.duration
      state.longMax = Math.max(state.longMax, entry.duration)
      if (!supportsLoaf && trackingFrames && entry.duration > 50) {
        state.framesOver50 += 1
      }
    }
  })
  observer.observe({ type: 'longtask', buffered: false })
  globalThis.__fleetGateRenderer = {
    pub(listenerCount, next, previous) {
      state.pubs += 1
      state.wakeups += listenerCount
      for (const key in next) {
        if (!Object.is(next[key], previous[key])) {
          return
        }
      }
      state.noop += 1
    },
    ptyFor,
    startTypingEcho() {
      typingEcho?.dispose?.()
      typingEcho = null
      if (typeof window.api?.pty?.onData !== 'function') {
        return false
      }
      const st = window.__store?.getState?.()
      const wid = st?.activeWorktreeId
      const tabs = wid ? (st.tabsByWorktree?.[wid] ?? []) : []
      const activeId = wid ? (st.activeTabIdByWorktree?.[wid] ?? tabs[0]?.id) : null
      const tab = tabs.find((entry) => entry.id === activeId) ?? tabs[0]
      const targetPtyId = ptyFor({ worktreeId: wid, tabId: tab?.id })
      if (!targetPtyId) {
        throw new Error('No focused PTY')
      }
      let echoed = 0
      // PTY messages can split an escape anywhere. Retain only the parser state.
      let state = 'text'
      const unsubscribe = window.api.pty.onData((payload) => {
        if ((targetPtyId && payload.id !== targetPtyId) || typeof payload.data !== 'string') {
          return
        }
        for (const ch of payload.data) {
          if (state === 'osc' || state === 'osc-escape') {
            if (ch === '\x07' || (state === 'osc-escape' && ch === '\\')) {
              state = 'text'
            } else {
              state = ch === '\x1b' ? 'osc-escape' : 'osc'
            }
          } else if (ch === '\x1b') {
            state = 'escape'
          } else if (state === 'escape') {
            state = ch === '[' ? 'csi' : ch === ']' ? 'osc' : 'text'
          } else if (state === 'csi') {
            if (ch >= '@' && ch <= '~') {
              state = 'text'
            }
          } else if (ch === (echoed % 20 === 19 ? ' ' : 'a')) {
            echoed += 1
          }
        }
      })
      typingEcho = {
        snapshot: () => ({ echoed }),
        dispose: () => unsubscribe?.()
      }
      return true
    },
    snapshotTypingEcho() {
      return typingEcho?.snapshot() ?? null
    },
    stopTypingEcho() {
      typingEcho?.dispose?.()
      typingEcho = null
    },
    reset(options = {}) {
      stopFrames()
      for (const key of Object.keys(state)) {
        state[key] = 0
      }
      if (options?.trackFrames) {
        startFrames()
      }
    },
    snapshot() {
      stopFrames()
      return { ...state }
    }
  }
}

function installLoadCounters() {
  const renderer = globalThis.__fleetGateRenderer
  if (renderer.watchLoad) {
    return
  }
  let load
  let stopLoad
  Object.assign(renderer, {
    async watchLoad({ terminals, sessionIds }) {
      const ids = new Set(terminals.map(renderer.ptyFor).filter(Boolean))
      const chats = new Set(sessionIds)
      if (ids.size !== terminals.length || chats.size !== sessionIds.length) {
        throw new Error('Missing stream identities')
      }
      const handle = await window.api.runtime.subscribe(
        { method: 'agentSession.subscribeStatus', params: {} },
        ({ ok, result }) => {
          const id = result?.session?.sessionId
          if (ok && result?.type === 'status' && chats.has(id)) {
            load?.chats.push([performance.now(), id])
          }
        }
      )
      const off = window.api.pty.onSideEffect(({ ptyId, replay }) => {
        if (!replay && ids.has(ptyId)) {
          load?.terms.push([performance.now(), ptyId])
        }
      })
      stopLoad = () => {
        off()
        handle.unsubscribe()
        load = null
      }
    },
    stopLoad() {
      stopLoad?.()
      stopLoad = null
    },
    resetLoad() {
      load = { start: performance.now(), terms: [], chats: [] }
    },
    memoryLoad(at) {
      const center = at - performance.timeOrigin
      const nearby = (events) => events.filter(([time]) => Math.abs(time - center) <= 500)
      return {
        terminals: new Set(nearby(load.terms).map(([, id]) => id)).size,
        chats: new Set(nearby(load.chats).map(([, id]) => id)).size
      }
    },
    readLoad(parts) {
      const elapsed = performance.now() - load.start
      const slices = Array.from({ length: parts }, () => ({ terms: [], chats: [] }))
      for (const key of ['terms', 'chats']) {
        for (const [time, id] of load[key]) {
          const index = Math.min(parts - 1, Math.floor((parts * (time - load.start)) / elapsed))
          slices[index][key].push(id)
        }
      }
      const counts = ({ terms, chats }, seconds) => ({
        seconds,
        terms: terms.length,
        terminals: new Set(terms).size,
        updates: chats.length,
        sessions: new Set(chats).size
      })
      return {
        ...counts(
          { terms: load.terms.map((e) => e[1]), chats: load.chats.map((e) => e[1]) },
          elapsed / 1000
        ),
        parts: slices.map((slice) => counts(slice, elapsed / 1000 / parts))
      }
    }
  })
}

/** Subscribes to the app store; its listener set is the one that grows with a subscription and shrinks after it. */
function watchStore(...sets) {
  const store = window.__store
  const sizes = () => sets.map((set) => set.size)
  const before = sizes()
  const stop = store.subscribe(() => {})
  const during = sizes()
  stop()
  const after = sizes()
  const listeners = sets.find(
    (_, index) => during[index] === before[index] + 1 && after[index] === before[index]
  )
  if (!listeners) {
    return false
  }
  store.subscribe((next, previous) => {
    globalThis.__fleetGateRenderer.pub(listeners.size - 1, next, previous)
  })
  return true
}

const MAX_SUBSCRIBE_WRAPPERS = 5

async function attachStoreProbe(cdp) {
  const send = async (method, params) => {
    const reply = await cdp.send(method, params)
    if (reply.exceptionDetails) {
      throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)
    }
    return reply
  }
  const properties = (objectId) => send('Runtime.getProperties', { objectId, ownProperties: true })
  const closureValues = async ({ objectId }) => {
    const { internalProperties = [] } = await properties(objectId)
    const scopes = internalProperties.find(({ name }) => name === '[[Scopes]]')?.value
    const innermost = scopes && (await properties(scopes.objectId)).result[0]?.value
    return /^(Closure|Block)/.test(innermost?.description)
      ? (await properties(innermost.objectId)).result.flatMap(({ value }) => value ?? [])
      : []
  }
  const objectGroup = 'fleet-gate-store'
  // V8 lists a function's closure only while the debugger is on.
  await send('Debugger.enable')
  try {
    const { result: subscribe } = await send('Runtime.evaluate', {
      expression: 'window.__store.subscribe',
      objectGroup
    })
    // The app wraps subscribe, so the set can sit behind functions that the wrappers call.
    let functions = [subscribe]
    for (let depth = 0; depth <= MAX_SUBSCRIBE_WRAPPERS && functions.length > 0; depth += 1) {
      const values = (await Promise.all(functions.map(closureValues))).flat()
      const { result } = await send('Runtime.callFunctionOn', {
        objectId: subscribe.objectId,
        functionDeclaration: watchStore.toString(),
        arguments: values
          .filter(({ subtype }) => subtype === 'set')
          .map(({ objectId }) => ({ objectId })),
        returnByValue: true
      })
      if (result.value) {
        return
      }
      functions = values.filter(({ type }) => type === 'function')
    }
    throw new Error("the app store's listener set was not found")
  } finally {
    // The handles include the store's state, which would otherwise stay in memory for the whole run.
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {})
    await cdp.send('Debugger.disable').catch(() => {})
  }
}

export async function installRendererProbe(page) {
  await page.evaluate(installPageCounters)
  await page.evaluate(installLoadCounters)
  const cdp = await page.context().newCDPSession(page)
  const storeError = await attachStoreProbe(cdp).then(
    () => null,
    (error) => String(error?.message ?? error).split('\n')[0]
  )
  let perfEnabled = false
  let trackTaskDuration = false
  let baselineTaskDurationSec = null
  const setPerformanceEnabled = async (enabled) => {
    if (enabled === perfEnabled) {
      return perfEnabled
    }
    if (enabled) {
      perfEnabled = await cdp.send('Performance.enable').then(
        () => true,
        () => false
      )
      return perfEnabled
    }
    await cdp.send('Performance.disable').catch(() => {})
    perfEnabled = false
    return false
  }
  const readTaskDuration = async () => {
    if (!perfEnabled) {
      return null
    }
    const response = await cdp.send('Performance.getMetrics').catch(() => null)
    const entry = response?.metrics?.find((metric) => metric.name === 'TaskDuration')
    return typeof entry?.value === 'number' ? entry.value : null
  }
  return {
    storeError,
    async reset(options = {}) {
      await page.evaluate((opts) => globalThis.__fleetGateRenderer.reset(opts), options)
      if (options?.trackFrames) {
        await setPerformanceEnabled(true)
        trackTaskDuration = true
        baselineTaskDurationSec = await readTaskDuration()
      } else {
        trackTaskDuration = false
        baselineTaskDurationSec = null
        await setPerformanceEnabled(false)
      }
    },
    async snapshot() {
      const afterTaskDurationSec = trackTaskDuration ? await readTaskDuration() : null
      const counters = await page.evaluate(() => globalThis.__fleetGateRenderer.snapshot())
      const { usedSize } = await cdp.send('Runtime.getHeapUsage')
      const taskDurationSec =
        trackTaskDuration &&
        typeof afterTaskDurationSec === 'number' &&
        typeof baselineTaskDurationSec === 'number'
          ? Math.max(0, afterTaskDurationSec - baselineTaskDurationSec)
          : null
      if (trackTaskDuration) {
        trackTaskDuration = false
        baselineTaskDurationSec = null
        await setPerformanceEnabled(false)
      }
      const storeCounters = storeError
        ? { pubs: Number.NaN, noop: Number.NaN, wakeups: Number.NaN }
        : {}
      return {
        ...counters,
        ...storeCounters,
        taskDurationSec,
        heapUsedMb: Math.round(usedSize / 1048576)
      }
    }
  }
}
