// Typing surface drivers and probe snapshot aggregation for the combined-load fleet scenario.
// Terminal clock stops on the 2nd animation frame after the typed letter appears in .xterm-rows;
// composer clock stops on the 2nd animation frame after the typed letter appears in the composer DOM.
import { armDomClock, cancelDomClock, dispatchKey, finishDomClock } from './fleet-gate-clocks.mjs'

const TYPING_CHARS_PER_SECOND = 10
const ECHO_TIMEOUT_MS = 10_000
const SURFACE_SETTLE_MS = 1_000
const TYPED_ALPHABET = 'abcdefghijklmnopqrstuvwxyz'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function withTimeout(promise, ms, fallback) {
  let timer = null
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms)
    })
  ]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer)
    }
  })
}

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
    ...(snapshots.some((item) => typeof item.ptySideEffects === 'number')
      ? { ptySideEffects: sum((item) => item.ptySideEffects) }
      : {}),
    ...(snapshots.some((item) => typeof item.chatStatusFrames === 'number')
      ? { chatStatusFrames: sum((item) => item.chatStatusFrames) }
      : {}),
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
      const xterm = textarea?.closest('.xterm') ?? null
      const rows = xterm?.querySelector('.xterm-rows') ?? null
      if (!ptyId || !textarea || !xterm || !rows) {
        return null
      }
      document
        .querySelectorAll('[data-fleet-gate-terminal="1"]')
        .forEach((node) => node.removeAttribute('data-fleet-gate-terminal'))
      xterm.setAttribute('data-fleet-gate-terminal', '1')
      const box = xterm.getBoundingClientRect()
      textarea.focus()
      return { ptyId, x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }, worktreeId)
    if (ready) {
      await page.mouse.click(ready.x, ready.y).catch(() => {})
      await page.evaluate(() => {
        document.querySelector('[data-fleet-gate-terminal="1"] .xterm-helper-textarea')?.focus?.()
      })
      await sleep(SURFACE_SETTLE_MS)
      // One unmeasured warmup keystroke verifies the shell echoes into the terminal's drawn DOM rows.
      const beforeX = await page.evaluate(() => {
        const text =
          document.querySelector('[data-fleet-gate-terminal="1"] .xterm-rows')?.textContent ?? ''
        return text.split('x').length - 1
      })
      const waitWarmup = page.evaluate(
        ({ prevCount, timeoutMs }) =>
          new Promise((resolve) => {
            const rows = document.querySelector('[data-fleet-gate-terminal="1"] .xterm-rows')
            if (!rows) {
              resolve(false)
              return
            }
            let done = false
            const finish = (ok) => {
              if (done) {
                return
              }
              done = true
              clearTimeout(timer)
              observer.disconnect()
              resolve(ok)
            }
            const check = () => {
              if ((rows.textContent ?? '').split('x').length - 1 > prevCount) {
                finish(true)
              }
            }
            const observer = new MutationObserver(check)
            observer.observe(rows, { subtree: true, childList: true, characterData: true })
            const timer = setTimeout(() => finish(false), timeoutMs)
            check()
          }),
        { prevCount: beforeX, timeoutMs: 15_000 }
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

/**
 * Verifies the terminal is focused with rendered .xterm-rows before the storm starts.
 * Each typed key is timed by armDomClock from window keydown event.timeStamp to the 2nd animation
 * frame after the letter appears in .xterm-rows (no Node/Playwright round trip).
 */
export async function installTerminalEchoListener(page, _ptyId) {
  return page.evaluate(() => {
    const active = document.activeElement
    const focused = Boolean(
      active?.classList?.contains('xterm-helper-textarea') || active?.closest?.('.xterm')
    )
    return focused && Boolean(document.querySelector('[data-fleet-gate-terminal="1"] .xterm-rows'))
  })
}

/** Drives a renderer-side 2-rAF typing clock using armDomClock + CDP key dispatch. */
async function driveTypedClock({ page, windowMs, mode }) {
  const samples = []
  let sent = 0
  let echoed = 0
  let stalled = 0
  const cdp = await page.context().newCDPSession(page)
  const rootSelector =
    mode === 'terminal'
      ? '[data-fleet-gate-terminal="1"] .xterm-rows'
      : '[data-fleet-gate-combined-composer="1"]'
  try {
    const started = Date.now()
    const deadline = started + windowMs
    let typed = ''
    while (Date.now() < deadline) {
      const char = TYPED_ALPHABET[sent % TYPED_ALPHABET.length]
      const nextTyped = `${typed}${char}`
      // Use a short sliding suffix in terminal mode so a scrolled-off prompt char cannot cancel a match.
      const needle = nextTyped.slice(-8)
      const budgetMs = Math.max(1_000, Math.min(ECHO_TIMEOUT_MS, deadline - Date.now() + 2_000))
      const baseline = await page.evaluate(
        ({ sel, targetNeedle, kind }) => {
          const el = document.querySelector(sel)
          if (!el) {
            return null
          }
          if (kind === 'terminal') {
            return (el.textContent ?? '').replace(/\s+/g, '').split(targetNeedle).length - 1
          }
          return (el.value ?? el.textContent ?? '').replace(/[\s\u00a0\u200b]/g, '').length
        },
        { sel: rootSelector, targetNeedle: needle, kind: mode }
      )
      const predicate =
        mode === 'terminal'
          ? `((document.querySelector(${JSON.stringify(rootSelector)})?.textContent ?? '').replace(/\\s+/g, '').split(${JSON.stringify(needle)}).length - 1) > ${String(baseline)}`
          : `(() => { const el = document.querySelector(${JSON.stringify(rootSelector)}); const t = (el?.value ?? el?.textContent ?? '').replace(/[\\s\\u00a0\\u200b]/g, ''); return t.length > ${String(baseline)} && t.endsWith(${JSON.stringify(char)}); })()`
      let timing = null
      if (typeof baseline === 'number') {
        try {
          await armDomClock(page, {
            eventType: 'keydown',
            keyFilter: char,
            rootSelector,
            predicate,
            timeoutMs: budgetMs
          })
          await dispatchKey(cdp, char, { text: char })
          timing = await withTimeout(
            finishDomClock(page).catch(() => null),
            budgetMs + 500,
            null
          )
        } catch {
          await cancelDomClock(page)
        }
      }
      sent += 1
      if (timing && Number.isFinite(timing.ms)) {
        typed = nextTyped
        echoed += 1
        samples.push(timing.ms)
      } else {
        stalled += 1
        samples.push(budgetMs)
      }
      await sleep(Math.max(0, started + (sent * 1_000) / TYPING_CHARS_PER_SECOND - Date.now()))
    }
  } finally {
    await cancelDomClock(page)
    await cdp.detach().catch(() => {})
  }
  return { samples, sent, echoed, stalled, error: null }
}

/**
 * Types into the focused terminal, measuring keydown event.timeStamp to the 2nd animation frame
 * after each typed letter appears in .xterm-rows (no Node/Playwright round trip).
 */
export function typeIntoFocusedTerminal({ page, windowMs }) {
  return driveTypedClock({ page, windowMs, mode: 'terminal' })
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

/**
 * Verifies the chat composer is focused before the storm starts; returns initial length or null.
 * Each typed key is timed by armDomClock from window keydown event.timeStamp to the 2nd animation
 * frame after the letter appears in the composer DOM (no Node/Playwright round trip).
 */
export async function installComposerEchoListener(page) {
  return page.evaluate(() => {
    const input = document.querySelector('[data-fleet-gate-combined-composer="1"]')
    const active = document.activeElement
    if (!input || !active || (active !== input && !input.contains(active))) {
      return null
    }
    return (input.value ?? input.textContent ?? '').replace(/[\s\u00a0\u200b]/g, '').length
  })
}

/**
 * Types into the focused chat composer, measuring keydown event.timeStamp to the 2nd animation frame
 * after each typed letter appears in the composer DOM (no Node/Playwright round trip).
 */
export function typeIntoFocusedComposer({ page, windowMs }) {
  return driveTypedClock({ page, windowMs, mode: 'composer' })
}
