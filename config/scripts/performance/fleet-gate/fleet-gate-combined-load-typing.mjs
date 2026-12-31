import { timeInput } from './fleet-gate-clocks.mjs'
// Typing surface drivers and probe snapshot aggregation for the combined-load fleet scenario.

const TYPING_CHARS_PER_SECOND = 10
const ECHO_TIMEOUT_MS = 10_000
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
    ...(snapshots.some((item) => typeof item.chatStatusFrames === 'number')
      ? { chatStatusFrames: sum((item) => item.chatStatusFrames) }
      : {}),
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
        const textarea = [...document.querySelectorAll('.xterm-helper-textarea')].find(
          (element) => {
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
          }
        )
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
      if (!warmed) {
        return null
      }
      await page.keyboard.press('Backspace')
      await sleep(200)
      return { ...ready, warmed: true }
    }
    await sleep(200)
  }
  return null
}

export async function typeUnderLoad(page, kind, windowMs) {
  const samples = []
  const started = Date.now()
  let sent = 0
  while (Date.now() < started + windowMs) {
    const key = TYPED_ALPHABET[sent % TYPED_ALPHABET.length]
    sent++
    try {
      samples.push(await timeInput(page, { kind, key }, () => page.keyboard.type(key)))
    } catch {
      samples.push(ECHO_TIMEOUT_MS)
      return { samples, sent, echoed: sent - 1, stalled: 1 }
    }
    await sleep(Math.max(0, started + (sent * 1000) / TYPING_CHARS_PER_SECOND - Date.now()))
  }
  const planned = (windowMs * TYPING_CHARS_PER_SECOND) / 1000
  const error = sent < planned * 0.8 ? `${sent} of ${planned} planned keys sent` : null
  return { samples, sent, echoed: sent, stalled: 0, error }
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
      // One unmeasured warmup keystroke verifies the composer has focus and accepts input.
      const beforeLen = await page.evaluate(() => {
        const input = document.querySelector('[data-fleet-gate-combined-composer="1"]')
        return (input?.value ?? input?.textContent ?? '').length
      })
      await page.keyboard.type('x')
      await sleep(150)
      const afterLen = await page.evaluate(() => {
        const input = document.querySelector('[data-fleet-gate-combined-composer="1"]')
        return (input?.value ?? input?.textContent ?? '').length
      })
      if (afterLen <= beforeLen) {
        return null
      }
      await page.keyboard.press('Backspace')
      await sleep(150)
      return { ...activated, warmed: true }
    }
    await sleep(200)
  }
  return null
}
