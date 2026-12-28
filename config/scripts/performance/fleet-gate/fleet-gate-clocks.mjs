// Renderer-side UI clocks, CDP input dispatch, and screencast frame-rate proof for the fleet gate.
export const FRAME_RATE_MIN_FPS = 55
export const FRAME_RATE_MAX_FPS = 65

// What is on the screen when each clock stops; shared between code comments and the gate report.
export const CLOCK_ENDPOINTS = {
  start:
    'process spawn to workspace list visible on screen and one typed letter shown in the input (2nd animation frame after DOM update)',
  terminalTyping:
    'keydown event in window to 2nd animation frame after the typed letter appears in the terminal drawn rows (.xterm-rows)',
  composerTyping:
    'keydown event in window to 2nd animation frame after the typed letter appears in the chat composer DOM',
  switch:
    'mousedown event on a workspace card to 2nd animation frame after the target workspace surface is visible (aria-hidden=false) with rendered content',
  chatOpen:
    'mousedown event on a chat tab to 2nd animation frame after the chat last message is visible in the active transcript DOM'
}

const VK = { Escape: 27, Backspace: 8, Control: 17, Shift: 16, F20: 131 }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Dispatches a single real keyboard input event over CDP. */
export async function dispatchKey(cdp, k, { text, ctrl = false, shift = false } = {}) {
  const mods = (ctrl ? 2 : 0) | (shift ? 8 : 0)
  const single = k.length === 1
  const send = (p) => cdp.send('Input.dispatchKeyEvent', p)
  const mod = (t, key, code, vk, m) =>
    send({ type: t, key, code, windowsVirtualKeyCode: vk, modifiers: m })
  if (ctrl) {
    await mod('keyDown', 'Control', 'ControlLeft', 17, 2)
  }
  if (shift) {
    await mod('keyDown', 'Shift', 'ShiftLeft', 16, mods)
  }
  const base = {
    key: single && shift ? k.toUpperCase() : k,
    code: single ? `Key${k.toUpperCase()}` : k,
    windowsVirtualKeyCode: single ? k.toUpperCase().charCodeAt(0) : (VK[k] ?? 0),
    modifiers: mods
  }
  await send({ type: 'keyDown', ...base, ...(text ? { text, unmodifiedText: text } : {}) })
  await send({ type: 'keyUp', ...base })
  if (shift) {
    await mod('keyUp', 'Shift', 'ShiftLeft', 16, ctrl ? 2 : 0)
  }
  if (ctrl) {
    await mod('keyUp', 'Control', 'ControlLeft', 17, 0)
  }
}

/** Dispatches a single real left-button mouse press and release over CDP. */
export async function dispatchClick(cdp, spot) {
  const base = { x: spot.x, y: spot.y, button: 'left', clickCount: 1 }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base, buttons: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base, buttons: 0 })
}

/** Starts a tiny CDP screencast and disables background throttling at firstWindow on every OS. */
export async function attachScreencast(app, page) {
  await app
    .evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) {
          w.webContents.setBackgroundThrottling(false)
        }
      }
    })
    .catch(() => {})
  const cdp = await page.context().newCDPSession(page)
  const onFrame = (f) =>
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
  cdp.on('Page.screencastFrame', onFrame)
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 5,
    maxWidth: 160,
    maxHeight: 100,
    everyNthFrame: 1
  })
  let stopped = false
  return {
    cdp,
    async stop() {
      if (stopped) {
        return
      }
      stopped = true
      cdp.off('Page.screencastFrame', onFrame)
      await cdp.send('Page.stopScreencast').catch(() => {})
      await cdp.detach().catch(() => {})
    }
  }
}

/** Proves the compositor is producing ~60 frames/s without load before any UI clock is trusted. */
export async function probeFrameRate(page, { frames = 16, timeoutMs = 5_000 } = {}) {
  const sampleOnce = () =>
    page.evaluate(
      ({ count, limitMs }) =>
        new Promise((resolve) => {
          const ts = []
          let done = false
          const finish = () => {
            if (!done) {
              done = true
              clearTimeout(timer)
              resolve(
                ts.length > 1 ? ts.slice(1).map((t, i) => Math.round((t - ts[i]) * 10) / 10) : []
              )
            }
          }
          const tick = (t) =>
            !done && ts.push(t) >= count ? finish() : !done && requestAnimationFrame(tick)
          const timer = setTimeout(finish, limitMs)
          requestAnimationFrame(tick)
        }),
      { count: frames, limitMs: timeoutMs }
    )
  const summarize = (samples) => {
    if (samples.length < 4) {
      return { fps: 0, medianIntervalMs: null, samples, ok: false }
    }
    const s = [...samples].sort((a, b) => a - b)
    const m = Math.floor(s.length / 2)
    const med = s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m]
    const fps = med > 0 ? Math.round((1_000 / med) * 10) / 10 : 0
    return {
      fps,
      medianIntervalMs: Math.round(med * 10) / 10,
      samples,
      ok: fps >= FRAME_RATE_MIN_FPS && fps <= FRAME_RATE_MAX_FPS
    }
  }
  let reading = summarize(await sampleOnce())
  if (!reading.ok) {
    await sleep(250)
    reading = summarize(await sampleOnce())
  }
  return reading
}

/** Arms a renderer clock: real CDP input event.timeStamp -> predicate true in DOM -> 2nd rAF performance.now(). */
export async function armDomClock(
  page,
  { eventType, keyFilter = null, rootSelector = null, predicate, timeoutMs = 15_000 }
) {
  const status = await page.evaluate(
    ({
      eventType: evt,
      keyFilter: filter,
      rootSelector: rootSel,
      predicate: pred,
      timeoutMs: t
    }) => {
      globalThis.__fleetGateClockCancel?.()
      const test = new Function(`return (${pred})`)
      try {
        if (test()) {
          return 'pre-true'
        }
      } catch {}
      const root = rootSel ? document.querySelector(rootSel) : document.documentElement
      if (!root) {
        return 'no-root'
      }
      const st = { start: null, matched: false, settled: false }
      let resolvePromise
      globalThis.__fleetGateClockDone = new Promise((r) => (resolvePromise = r))
      const detach = () => {
        mo.disconnect()
        window.removeEventListener(evt, onInput, true)
        if (evt === 'keydown') {
          window.removeEventListener('input', check, true)
        }
      }
      const finish = (v) => {
        if (st.settled) {
          return
        }
        st.settled = true
        detach()
        clearTimeout(timer)
        if (globalThis.__fleetGateClockCancel === cancel) {
          delete globalThis.__fleetGateClockCancel
        }
        resolvePromise(v)
      }
      const cancel = () => finish({ error: 'clock cancelled', inputSeen: st.start !== null })
      globalThis.__fleetGateClockCancel = cancel
      const onInput = (e) => {
        if (st.start === null && (!filter || String(e.key ?? '').toLowerCase() === filter)) {
          st.start = e.timeStamp
        }
      }
      const check = () => {
        if (st.start === null || st.matched || st.settled) {
          return
        }
        let ok = false
        try {
          ok = Boolean(test())
        } catch {}
        if (!ok) {
          return
        }
        st.matched = true
        const domCommitAt = performance.now()
        detach()
        // Wait two animation frames so layout/paint/commit has landed on screen.
        requestAnimationFrame(
          () =>
            !st.settled &&
            requestAnimationFrame(
              () =>
                !st.settled &&
                finish({
                  ms: performance.now() - st.start,
                  start: st.start,
                  domCommitAt,
                  end: performance.now()
                })
            )
        )
      }
      const mo = new MutationObserver(check)
      mo.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
      window.addEventListener(evt, onInput, true)
      if (evt === 'keydown') {
        window.addEventListener('input', check, true)
      }
      const timer = setTimeout(
        () =>
          finish({
            error: `expected DOM not observed within ${String(t)} ms`,
            inputSeen: st.start !== null
          }),
        t
      )
      return 'armed'
    },
    { eventType, keyFilter, rootSelector, predicate, timeoutMs }
  )
  if (status !== 'armed') {
    throw new Error(`dom clock not armed (${status}): ${predicate.slice(0, 160)}`)
  }
}

export async function finishDomClock(page) {
  const value = await page.evaluate(() => globalThis.__fleetGateClockDone)
  if (!value || value.error) {
    throw new Error(value?.error ?? 'dom clock returned empty result')
  }
  return value
}

export const cancelDomClock = (page) =>
  page.evaluate(() => globalThis.__fleetGateClockCancel?.()).catch(() => {})

/** Predicate: target workspace surface is visible (aria-hidden=false) with rendered content. */
export const surfaceVisiblePredicate = (worktreeId) =>
  `(() => { const s = document.querySelector('[data-workspace-surface-id=' + ${JSON.stringify(JSON.stringify(worktreeId))} + ']'); return Boolean(s && s.getAttribute('aria-hidden') === 'false' && s.querySelector('[data-tab-group-body-id] *')); })()`

/** Predicate: target chat overlay is visible and its last message containing marker is laid out. */
export const chatLastMessagePredicate = (tabId, marker) =>
  `(() => { const h = document.querySelector('[data-structured-agent-session-overlay-tab-id=' + ${JSON.stringify(JSON.stringify(tabId))} + ']'); if (!h || h.getAttribute('aria-hidden') !== 'false') return false; const match = [...h.querySelectorAll('[data-native-chat-message-id]')].findLast((el) => (el.textContent ?? '').includes(${JSON.stringify(marker)})); return Boolean(match && match.getBoundingClientRect().height > 0); })()`

/**
 * Start clock: process spawn -> workspace list visible on screen plus one typed letter ('x')
 * shown in the jump palette input, stopped on the 2nd animation frame after the DOM update.
 */
export async function measureStartToUsable(page, cdp, spawnEpoch, { timeoutMs = 240_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let sentAt = 0
  let searchClickAt = 0
  let listSeenAt = 0
  while (Date.now() < deadline) {
    const state = await page
      .evaluate(() => {
        const p = (globalThis.__fleetGateStart ??= {
          installed: false,
          listAt: null,
          typedAt: null,
          rafPending: false,
          input: null
        })
        const hasWs = () =>
          [...document.querySelectorAll('[data-worktree-card-surface], [data-worktree-id]')].some(
            (e) => {
              const r = e.getBoundingClientRect()
              return r.width > 0 && r.height > 0
            }
          )
        const maybeComplete = () => {
          if (p.typedAt !== null || p.rafPending || !hasWs()) {
            return
          }
          const el = document.querySelector('[data-fg-launch-input]')
          if (
            !el ||
            document.activeElement !== el ||
            !(el.value ?? el.textContent ?? '').toLowerCase().includes('x')
          ) {
            return
          }
          p.rafPending = true
          // Stop on the 2nd animation frame after both workspace list and typed letter are in the DOM.
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              p.typedAt = performance.now()
              p.rafPending = false
            })
          )
        }
        if (!p.installed) {
          p.installed = true
          document.addEventListener('input', maybeComplete, true)
        }
        if (p.listAt === null && hasWs()) {
          p.listAt = performance.now()
        }
        if (p.listAt !== null && p.typedAt === null) {
          const input = document.querySelector('[cmdk-input]')
          if (input) {
            input.setAttribute('data-fg-launch-input', '1')
            p.input = 'jump palette input'
            if (document.activeElement !== input) {
              input.focus()
            }
            maybeComplete()
          }
        }
        const el = document.querySelector('[data-fg-launch-input]')
        return {
          origin: performance.timeOrigin,
          listAt: p.listAt,
          typedAt: p.typedAt,
          input: p.input,
          palette: Boolean(el),
          focused: Boolean(el) && document.activeElement === el
        }
      })
      .catch(() => null)
    if (state?.typedAt != null) {
      const listMs = state.origin + state.listAt - spawnEpoch
      const startMs =
        Math.max(state.origin + state.listAt, state.origin + state.typedAt) - spawnEpoch
      await dispatchKey(cdp, 'Escape').catch(() => {})
      return {
        startMs,
        listMs,
        input: state.input,
        error: null,
        note: `spawn -> workspace list (${String(Math.round(listMs))} ms) + 'x' drawn in ${String(state.input)} (${String(Math.round(startMs))} ms)`
      }
    }
    if (state?.listAt != null && !listSeenAt) {
      listSeenAt = Date.now()
    }
    if (listSeenAt && !state?.focused && Date.now() - listSeenAt > 60_000) {
      return {
        startMs: Number.NaN,
        listMs: Number.NaN,
        input: null,
        error: 'start clock: jump palette input never took focus in 60 s',
        note: 'start clock failed'
      }
    }
    if (state?.listAt != null && !state.palette && Date.now() - searchClickAt > 2_000) {
      searchClickAt = Date.now()
      const spot = await page
        .evaluate(() => {
          const r = [...document.querySelectorAll('button[aria-label^="Search "]')]
            .map((e) => e.getBoundingClientRect())
            .find((b) => b.width > 0 && b.height > 0)
          return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
        })
        .catch(() => null)
      if (spot) {
        await dispatchClick(cdp, spot).catch(() => {})
      }
    }
    if (state?.focused && Date.now() - sentAt > 400) {
      sentAt = Date.now()
      await dispatchKey(cdp, 'x', { text: 'x' }).catch(() => {})
    }
    await sleep(20)
  }
  return {
    startMs: Number.NaN,
    listMs: Number.NaN,
    input: null,
    error: `start clock: timed out after ${String(timeoutMs / 1_000)} s`,
    note: 'start clock timed out'
  }
}

/** Records the start clock reading onto a mode run result. */
export function recordStartClock(result, startTiming) {
  result.start = startTiming
  result.windows.start = {
    driven: { note: startTiming?.note ?? 'start not measured' },
    undriven: startTiming?.error ?? null,
    elapsedMs: Number.isFinite(startTiming?.startMs) ? startTiming.startMs : 0,
    metrics: Number.isFinite(startTiming?.startMs) ? { startMs: startTiming.startMs } : null,
    topOut: [],
    topIn: []
  }
  if (startTiming?.error) {
    result.incomplete.push(startTiming.error)
  }
}

/** Measures no-load frame rate and flags mode runs outside 55-65 fps so clocks are never trusted silently. */
export async function checkNoLoadFrameRate(page, result, { label, enforce }) {
  result.frameRate = await probeFrameRate(page)
  console.log(
    `[fleet-gate] ${label} frame rate (no load): ${String(result.frameRate.fps)} fps (median ${String(result.frameRate.medianIntervalMs)} ms)`
  )
  if (enforce && !result.frameRate.ok) {
    result.incomplete.push(
      `frame rate ${String(result.frameRate.fps)} fps outside ${String(FRAME_RATE_MIN_FPS)}-${String(FRAME_RATE_MAX_FPS)} fps without load; clocks not trusted`
    )
  }
}

/** Closes floating corner intro/notice cards that sit over sidebar cards and tab bars on fresh profiles. */
export async function dismissFloatingNotices(page) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const clicked = await page.evaluate(() => {
      const btn =
        document.querySelector(
          '[data-paints-over-native-views] button[data-close-button], [role="complementary"] button[data-close-button]'
        ) ??
        [...document.querySelectorAll('[data-paints-over-native-views] button')].find((e) =>
          /^(not now|no thanks|got it|later|dismiss)$/i.test((e.textContent ?? '').trim())
        )
      if (!btn) {
        return false
      }
      btn.click()
      return true
    })
    if (!clicked) {
      return
    }
    await sleep(150)
  }
}
