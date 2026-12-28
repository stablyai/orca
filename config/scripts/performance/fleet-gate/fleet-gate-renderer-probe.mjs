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
    frameCount: 0,
    ptySideEffects: 0,
    chatStatusFrames: 0
  }
  const ptySideEffectCounted = typeof window.api?.pty?.onSideEffect === 'function'
  if (ptySideEffectCounted) {
    window.api.pty.onSideEffect(() => {
      state.ptySideEffects += 1
    })
  }
  let chatStatusUnsub = null
  let chatStatusCounted = false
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
    async startChatStatus() {
      if (chatStatusUnsub) {
        return true
      }
      const subscribe = window.api?.runtime?.subscribe
      if (typeof subscribe !== 'function') {
        chatStatusCounted = false
        return false
      }
      try {
        const handle = await subscribe(
          { method: 'agentSession.subscribeStatus', params: {} },
          (response) => {
            const result = response?.ok === true ? response.result : null
            if (result?.type === 'status' && typeof result?.session?.sessionId === 'string') {
              state.chatStatusFrames += 1
            }
          }
        )
        chatStatusUnsub = () => handle?.unsubscribe?.()
        chatStatusCounted = true
        return true
      } catch {
        chatStatusCounted = false
        return false
      }
    },
    stopChatStatus() {
      chatStatusUnsub?.()
      chatStatusUnsub = null
      chatStatusCounted = false
    },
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
      const leafId = tab ? st.terminalLayoutsByTabId?.[tab.id]?.activeLeafId : null
      const targetPtyId =
        (tab && leafId ? st.ptyIdsByTabId?.[tab.id]?.[leafId] : null) ?? tab?.ptyId ?? null
      const pending = []
      let echoed = 0
      const unsubscribe = window.api.pty.onData((payload) => {
        if ((targetPtyId && payload.id !== targetPtyId) || typeof payload.data !== 'string') {
          return
        }
        for (const ch of stripAnsi(payload.data)) {
          const hit = pending.indexOf(ch)
          if (hit !== -1) {
            pending.splice(hit, 1)
            echoed += 1
          }
        }
      })
      typingEcho = {
        expect: (ch) => pending.push(ch),
        snapshot: () => ({ echoed, pending: pending.length }),
        dispose: () => unsubscribe?.()
      }
      return true
    },
    expectTypingChar(ch) {
      typingEcho?.expect(ch)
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
      return {
        ...state,
        ptySideEffectCounted,
        chatStatusCounted,
        longMs: Math.round(state.longMs),
        longMax: Math.round(state.longMax)
      }
    }
  }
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
    async startChatStatus() {
      return page.evaluate(() => globalThis.__fleetGateRenderer.startChatStatus())
    },
    async stopChatStatus() {
      await page.evaluate(() => globalThis.__fleetGateRenderer.stopChatStatus()).catch(() => {})
    },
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
