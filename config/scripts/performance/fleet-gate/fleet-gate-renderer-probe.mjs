// Renderer counters over CDP: store publications, subscriber wakeups, no-op publications, long tasks, heap.

import { locateStoreNotifications } from './fleet-gate-store-notify.mjs'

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
  const stripAnsi = (text) => {
    let out = ''
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) !== 27) {
        out += text[i]
        continue
      }
      const next = text[i + 1]
      if (next === '[') {
        i += 2
        while (i < text.length && (text.charCodeAt(i) < 64 || text.charCodeAt(i) > 126)) {
          i += 1
        }
      } else if (next === ']') {
        i += 2
        while (i < text.length && text.charCodeAt(i) !== 7) {
          if (text.charCodeAt(i) === 27 && text[i + 1] === '\\') {
            i += 1
            break
          }
          i += 1
        }
      }
    }
    return out
  }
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
    // Called from the breakpoint condition; returning false keeps the breakpoint from pausing.
    pub(listenerCount, next, previous) {
      state.pubs += 1
      state.wakeups += listenerCount
      if (next && previous && typeof next === 'object' && typeof previous === 'object') {
        let changed = false
        for (const key in next) {
          if (!Object.is(next[key], previous[key])) {
            changed = true
            break
          }
        }
        if (!changed) {
          state.noop += 1
        }
      }
      return false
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
      const unsubscribe = window.api.pty.onData((payload) => {
        if ((targetPtyId && payload.id !== targetPtyId) || typeof payload.data !== 'string') {
          return
        }
        for (const ch of stripAnsi(payload.data)) {
          const expected = echoed % 20 === 19 ? ' ' : 'a'
          if (ch === expected) {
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

function offsetToLocation(source, offset) {
  let line = 0
  let lineStart = 0
  for (let index = source.indexOf('\n'); index !== -1 && index < offset;) {
    line += 1
    lineStart = index + 1
    index = source.indexOf('\n', lineStart)
  }
  return { lineNumber: line, columnNumber: offset - lineStart }
}

export async function installRendererProbe(page) {
  await page.evaluate(installPageCounters)
  await page.evaluate(installLoadCounters)
  const cdp = await page.context().newCDPSession(page)
  const scripts = []
  const onScriptParsed = (event) => scripts.push(event)
  cdp.on('Debugger.scriptParsed', onScriptParsed)
  const debuggerEnabled = await cdp.send('Debugger.enable').then(
    () => true,
    () => false
  )
  if (debuggerEnabled) {
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  cdp.off('Debugger.scriptParsed', onScriptParsed)
  let breakpoints = 0
  let attachmentFailed = !debuggerEnabled
  for (const script of scripts) {
    // A split renderer chunk can contain just the store factory and its React bindings.
    if (!script.url) {
      continue
    }
    const scriptContents = await cdp
      .send('Debugger.getScriptSource', { scriptId: script.scriptId })
      .catch(() => null)
    if (!scriptContents) {
      attachmentFailed = true
      continue
    }
    const { scriptSource } = scriptContents
    if (!scriptSource) {
      continue
    }
    for (const { start, end, listeners, next, previous } of locateStoreNotifications(
      scriptSource
    )) {
      const possible = await cdp
        .send('Debugger.getPossibleBreakpoints', {
          start: { scriptId: script.scriptId, ...offsetToLocation(scriptSource, start) },
          end: { scriptId: script.scriptId, ...offsetToLocation(scriptSource, end) },
          restrictToFunction: true
        })
        .catch(() => null)
      const location = possible?.locations[0]
      if (!location) {
        attachmentFailed = true
        continue
      }
      const breakpoint = await cdp
        .send('Debugger.setBreakpoint', {
          location,
          condition: `globalThis.__fleetGateRenderer ? globalThis.__fleetGateRenderer.pub(${listeners}.size, ${next}, ${previous}) : false`
        })
        .catch(() => null)
      if (breakpoint) {
        breakpoints += 1
      } else {
        attachmentFailed = true
      }
    }
  }
  const storeMeasured = breakpoints > 0 && !attachmentFailed
  if (!storeMeasured && debuggerEnabled) {
    await cdp.send('Debugger.disable').catch(() => {})
  }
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
    breakpoints,
    storeMeasured,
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
      return { ...counters, taskDurationSec, heapUsedMb: Math.round(usedSize / 1048576) }
    }
  }
}
