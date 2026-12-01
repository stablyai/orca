// Typing surface drivers and probe snapshot aggregation for the combined-load fleet scenario.

const TYPING_CHARS_PER_SECOND = 10
const ECHO_TIMEOUT_MS = 15_000
const SURFACE_SETTLE_MS = 1_000
const TYPED_ALPHABET = 'abcdefghijklmnopqrstuvwxyz'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Nearest-rank percentile (e.g. p = 99 for p99); NaN for empty input. */
export function percentile(values, p) {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (finite.length === 0) {
    return Number.NaN
  }
  const index = Math.min(finite.length - 1, Math.max(0, Math.ceil((p / 100) * finite.length) - 1))
  return finite[index]
}

export function summarizeEchoLatencies(samples) {
  const finite = samples.filter(Number.isFinite)
  const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : Number.NaN)
  return {
    count: finite.length,
    p50: round1(percentile(finite, 50)),
    p95: round1(percentile(finite, 95)),
    p99: round1(percentile(finite, 99)),
    max: finite.length > 0 ? round1(Math.max(...finite)) : Number.NaN
  }
}

function mergeChannelMaps(maps) {
  const merged = new Map()
  for (const record of maps) {
    for (const [channel, row] of Object.entries(record ?? {})) {
      const existing = merged.get(channel) ?? { n: 0, bytes: 0, noop: 0 }
      existing.n += row.n ?? 0
      existing.bytes += row.bytes ?? 0
      existing.noop += row.noop ?? 0
      merged.set(channel, existing)
    }
  }
  return Object.fromEntries([...merged.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 25))
}

/** Combine main-probe snapshots from back-to-back measured segments of one scenario. */
export function mergeMainSnapshots(snapshots) {
  if (snapshots.length === 0) {
    return null
  }
  const sum = (read) => snapshots.reduce((total, item) => total + (read(item) ?? 0), 0)
  return {
    invokeCounted: snapshots.every((item) => item.invokeCounted),
    out: {
      n: sum((item) => item.out?.n),
      bytes: sum((item) => item.out?.bytes),
      noop: sum((item) => item.out?.noop)
    },
    in: {
      n: sum((item) => item.in?.n),
      bytes: sum((item) => item.in?.bytes)
    },
    outByChannel: mergeChannelMaps(snapshots.map((item) => item.outByChannel)),
    inByChannel: mergeChannelMaps(snapshots.map((item) => item.inByChannel)),
    stalls100: sum((item) => item.stalls100),
    stalls500: sum((item) => item.stalls500),
    stallMaxMs: Math.max(...snapshots.map((item) => item.stallMaxMs ?? 0)),
    loopDelayP99Ms: Math.max(...snapshots.map((item) => item.loopDelayP99Ms ?? 0)),
    heapUsedMb: snapshots.at(-1).heapUsedMb
  }
}

/** Combine renderer-probe snapshots from back-to-back measured segments of one scenario. */
export function mergeRendererSnapshots(snapshots) {
  if (snapshots.length === 0) {
    return null
  }
  const sum = (read) => snapshots.reduce((total, item) => total + (read(item) ?? 0), 0)
  const taskDurations = snapshots.map((item) => item.taskDurationSec)
  const hasAllTaskDurations = taskDurations.every((value) => typeof value === 'number')
  return {
    pubs: sum((item) => item.pubs),
    wakeups: sum((item) => item.wakeups),
    noop: sum((item) => item.noop),
    longN: sum((item) => item.longN),
    longMs: sum((item) => item.longMs),
    longMax: Math.max(...snapshots.map((item) => item.longMax ?? 0)),
    framesOver50: sum((item) => item.framesOver50),
    frameCount: sum((item) => item.frameCount),
    taskDurationSec: hasAllTaskDurations
      ? taskDurations.reduce((total, value) => total + value, 0)
      : null,
    heapUsedMb: snapshots.at(-1).heapUsedMb
  }
}

/** Shows a clean workspace's terminal tab and waits until xterm and its live PTY are ready. */
export async function showCleanTerminal(page, worktreeId) {
  await page.evaluate((target) => {
    const state = window.__store.getState()
    if (state.activeView !== 'terminal') {
      state.setActiveView('terminal')
    }
    if (state.activeWorktreeId !== target) {
      state.setActiveWorktree(target)
    }
    const tabs = window.__store.getState().tabsByWorktree?.[target] ?? []
    if (tabs[0]) {
      window.__store.getState().setActiveTab?.(tabs[0].id)
      window.__store.getState().setActiveTabType?.('terminal', target)
    }
  }, worktreeId)

  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const ready = await page.evaluate((target) => {
      const isVisible = (element) => {
        if (!element) {
          return false
        }
        const rect = element.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) {
          return false
        }
        for (let node = element; node; node = node.parentElement) {
          const style = getComputedStyle(node)
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false
          }
        }
        return true
      }
      const state = window.__store.getState()
      const tabs = state.tabsByWorktree?.[target] ?? []
      const activeId = state.activeTabIdByWorktree?.[target] ?? tabs[0]?.id
      const tab = tabs.find((entry) => entry.id === activeId) ?? tabs[0]
      const leafId = tab ? state.terminalLayoutsByTabId?.[tab.id]?.activeLeafId : null
      const ptyId =
        (tab && leafId ? state.ptyIdsByTabId?.[tab.id]?.[leafId] : null) ?? tab?.ptyId ?? null
      const textarea = [...document.querySelectorAll('.xterm-helper-textarea')].find((element) =>
        isVisible(element.closest('.xterm'))
      )
      if (!ptyId || !textarea) {
        return null
      }
      const box = textarea.closest('.xterm').getBoundingClientRect()
      textarea.focus()
      return { ptyId, x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }, worktreeId)
    if (ready) {
      await page.mouse.click(ready.x, ready.y).catch(() => {})
      await page.evaluate(() => {
        const textarea = [...document.querySelectorAll('.xterm-helper-textarea')].find((element) => {
          const xterm = element.closest('.xterm')
          if (!xterm) {
            return false
          }
          const rect = xterm.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) {
            return false
          }
          for (let node = xterm; node; node = node.parentElement) {
            const style = getComputedStyle(node)
            if (
              style.display === 'none' ||
              style.visibility === 'hidden' ||
              style.opacity === '0'
            ) {
              return false
            }
          }
          return true
        })
        textarea?.focus()
      })
      await sleep(SURFACE_SETTLE_MS)
      // One unmeasured warmup keystroke verifies the shell prompt is booted and echoing.
      const waitWarmup = page.evaluate(
        ({ targetPtyId, timeoutMs }) =>
          new Promise((resolve) => {
            let done = false
            const finish = (ok) => {
              if (done) {
                return
              }
              done = true
              clearTimeout(timer)
              unsubscribe?.()
              resolve(ok)
            }
            const timer = setTimeout(() => finish(false), timeoutMs)
            const unsubscribe = window.api.pty.onData((payload) => {
              if (
                payload.id === targetPtyId &&
                typeof payload.data === 'string' &&
                payload.data.includes('x')
              ) {
                finish(true)
              }
            })
          }),
        { targetPtyId: ready.ptyId, timeoutMs: 15_000 }
      )
      await sleep(50)
      const [warmed] = await Promise.all([waitWarmup, page.keyboard.type('x')])
      if (warmed) {
        await page.keyboard.press('Backspace')
        await sleep(200)
      }
      return ready
    }
    await sleep(200)
  }
  return null
}

/** Types into the focused terminal, measuring keystroke-to-pty:data echo latency for each key. */
export async function typeIntoFocusedTerminal({ page, ptyId, windowMs }) {
  const focused = await page.evaluate(() => {
    const active = document.activeElement
    return Boolean(
      active?.classList?.contains('xterm-helper-textarea') || active?.closest?.('.xterm')
    )
  })
  if (!focused) {
    return {
      samples: [],
      sent: 0,
      echoed: 0,
      timedOut: 0,
      error: 'focused terminal lost keyboard focus'
    }
  }
  await page.evaluate((targetPtyId) => {
    globalThis.__fleetGateTerminalEcho?.dispose?.()
    let buffer = ''
    let pending = null
    const tryResolve = () => {
      if (!pending) {
        return
      }
      const index = buffer.indexOf(pending.char)
      if (index !== -1) {
        buffer = buffer.slice(index + pending.char.length)
        const resolve = pending.resolve
        clearTimeout(pending.timer)
        pending = null
        resolve(true)
      }
    }
    const unsubscribe = window.api.pty.onData((payload) => {
      if (payload.id !== targetPtyId || typeof payload.data !== 'string') {
        return
      }
      buffer += payload.data
      if (buffer.length > 4096) {
        buffer = buffer.slice(-1024)
      }
      tryResolve()
    })
    globalThis.__fleetGateTerminalEcho = {
      waitFor(char, timeoutMs) {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(false)
          pending = null
        }
        const index = buffer.indexOf(char)
        if (index !== -1) {
          buffer = buffer.slice(index + char.length)
          return Promise.resolve(true)
        }
        return new Promise((resolve) => {
          pending = {
            char,
            resolve,
            timer: setTimeout(() => {
              if (pending?.resolve === resolve) {
                pending = null
                resolve(false)
              }
            }, timeoutMs)
          }
        })
      },
      dispose() {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(false)
          pending = null
        }
        unsubscribe?.()
      }
    }
  }, ptyId)

  const samples = []
  let sent = 0
  let echoed = 0
  let timedOut = 0
  try {
    const started = Date.now()
    const deadline = started + windowMs
    while (Date.now() < deadline) {
      const char = TYPED_ALPHABET[sent % TYPED_ALPHABET.length]
      const t0 = performance.now()
      const [ok] = await Promise.all([
        page.evaluate(
          ({ expected, timeoutMs }) =>
            globalThis.__fleetGateTerminalEcho.waitFor(expected, timeoutMs),
          { expected: char, timeoutMs: ECHO_TIMEOUT_MS }
        ),
        page.keyboard.type(char)
      ])
      const elapsed = performance.now() - t0
      sent += 1
      if (ok) {
        echoed += 1
        samples.push(elapsed)
      } else {
        timedOut += 1
      }
      await sleep(Math.max(0, started + (sent * 1_000) / TYPING_CHARS_PER_SECOND - Date.now()))
    }
  } finally {
    await page.evaluate(() => {
      globalThis.__fleetGateTerminalEcho?.dispose?.()
      delete globalThis.__fleetGateTerminalEcho
    })
  }
  return { samples, sent, echoed, timedOut, error: null }
}

/** Shows a clean workspace's native-chat tab and focuses its composer input. */
export async function showCleanChatComposer(page, preferredWorktreeId, excludedIds) {
  const activated = await page.evaluate(
    ({ preferred, excluded }) => {
      const state = window.__store.getState()
      if (state.activeView !== 'terminal') {
        state.setActiveView('terminal')
      }
      const skip = new Set(excluded)
      const findTab = (worktreeId) =>
        (state.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
          (candidate) => candidate.contentType === 'agent-session'
        )
      let target = preferred
      let tab = findTab(preferred)
      if (!tab) {
        for (const [worktreeId] of Object.entries(state.unifiedTabsByWorktree ?? {})) {
          if (skip.has(worktreeId)) {
            continue
          }
          const candidate = findTab(worktreeId)
          if (candidate) {
            target = worktreeId
            tab = candidate
            break
          }
        }
      }
      if (!tab) {
        return null
      }
      if (state.activeWorktreeId !== target) {
        state.setActiveWorktree(target)
      }
      window.__store.getState().activateTab(tab.id, { worktreeId: target })
      return { tabId: tab.id, worktreeId: target }
    },
    { preferred: preferredWorktreeId, excluded: excludedIds }
  )
  if (!activated) {
    return null
  }

  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const found = await page.evaluate(() => {
      const isVisible = (element) => {
        const rect = element.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) {
          return false
        }
        for (let node = element; node; node = node.parentElement) {
          const style = getComputedStyle(node)
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false
          }
        }
        return true
      }
      const scopes = [...document.querySelectorAll('[data-native-chat-composer-scope]')]
      for (const scope of scopes) {
        const input = scope.querySelector(
          'textarea, [contenteditable]:not([contenteditable="false"])'
        )
        if (!input || !isVisible(input)) {
          continue
        }
        input.setAttribute('data-fleet-gate-combined-composer', '1')
        const box = input.getBoundingClientRect()
        input.focus()
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      }
      return null
    })
    if (found) {
      await page.mouse.click(found.x, found.y).catch(() => {})
      await page.evaluate(() => {
        document.querySelector('[data-fleet-gate-combined-composer="1"]')?.focus?.()
      })
      await sleep(SURFACE_SETTLE_MS)
      return activated
    }
    await sleep(200)
  }
  return null
}

/** Types into the focused chat composer, measuring keystroke-to-DOM-update latency for each key. */
export async function typeIntoFocusedComposer({ page, windowMs }) {
  const focusCheck = await page.evaluate(() => {
    const input = document.querySelector('[data-fleet-gate-combined-composer="1"]')
    const active = document.activeElement
    if (!input || !active) {
      return false
    }
    return active === input || input.contains(active)
  })
  if (!focusCheck) {
    return {
      samples: [],
      sent: 0,
      echoed: 0,
      timedOut: 0,
      error: 'focused chat composer lost keyboard focus'
    }
  }
  const initialLen = await page.evaluate(() => {
    globalThis.__fleetGateComposerEcho?.dispose?.()
    const readLength = () => {
      const input =
        document.querySelector('[data-fleet-gate-combined-composer="1"]') ??
        document.activeElement?.closest?.('[contenteditable="true"], textarea')
      return (input?.value ?? input?.textContent ?? '').length
    }
    let pending = null
    const check = () => {
      if (!pending) {
        return
      }
      const len = readLength()
      if (len >= pending.minLen) {
        const resolve = pending.resolve
        clearTimeout(pending.timer)
        pending = null
        resolve(len)
      }
    }
    const target = document.querySelector('[data-fleet-gate-combined-composer="1"]')
    const observer = new MutationObserver(check)
    if (target) {
      observer.observe(target, { subtree: true, characterData: true, childList: true })
      target.addEventListener('input', check, true)
    }
    globalThis.__fleetGateComposerEcho = {
      waitForLength(minLen, timeoutMs) {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(null)
          pending = null
        }
        const currentLen = readLength()
        if (currentLen >= minLen) {
          return Promise.resolve(currentLen)
        }
        return new Promise((resolve) => {
          pending = {
            minLen,
            resolve,
            timer: setTimeout(() => {
              if (pending?.resolve === resolve) {
                pending = null
                resolve(null)
              }
            }, timeoutMs)
          }
        })
      },
      dispose() {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(null)
          pending = null
        }
        observer.disconnect()
        target?.removeEventListener('input', check, true)
      }
    }
    return readLength()
  })

  const samples = []
  let sent = 0
  let echoed = 0
  let timedOut = 0
  let expectedLen = initialLen + 1
  try {
    const started = Date.now()
    const deadline = started + windowMs
    while (Date.now() < deadline) {
      const char = TYPED_ALPHABET[sent % TYPED_ALPHABET.length]
      const targetLen = expectedLen
      const t0 = performance.now()
      const [actualLen] = await Promise.all([
        page.evaluate(
          ({ minLen, timeoutMs }) =>
            globalThis.__fleetGateComposerEcho.waitForLength(minLen, timeoutMs),
          { minLen: targetLen, timeoutMs: ECHO_TIMEOUT_MS }
        ),
        page.keyboard.type(char)
      ])
      const elapsed = performance.now() - t0
      sent += 1
      if (typeof actualLen === 'number') {
        expectedLen = actualLen + 1
        echoed += 1
        samples.push(elapsed)
      } else {
        timedOut += 1
      }
      await sleep(Math.max(0, started + (sent * 1_000) / TYPING_CHARS_PER_SECOND - Date.now()))
    }
  } finally {
    await page.evaluate(() => {
      globalThis.__fleetGateComposerEcho?.dispose?.()
      delete globalThis.__fleetGateComposerEcho
    })
  }
  return { samples, sent, echoed, timedOut, error: null }
}
