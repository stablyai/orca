import { createChatBurst, pointClaudeAtStub } from './fleet-gate-launch-burst.mjs'

// Stop two frames after the target appears. Read both timestamps in the window.
export async function timeInput(page, target, send) {
  const clock = await page.evaluateHandle(({ kind, id, marker, key, spawn }) => {
    const focused = document.activeElement
    const terminal = kind === 'terminal' ? focused.closest('.xterm') : null
    const field = spawn
      ? '[data-worktree-title-rename-input]'
      : '[data-fleet-gate-combined-composer]'
    const root = kind === 'terminal' ? terminal : focused.closest(field)
    if (key && !root) {
      throw new Error('Lost typing focus')
    }
    const hit = (el) => {
      if (!el?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        return false
      }
      const { left, top, width, height } = el.getBoundingClientRect()
      // Hit testing respects the window and every clipping scroll ancestor.
      return (
        width > 0 &&
        height > 0 &&
        el.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      )
    }
    const text = () => {
      if (!terminal) {
        return root.value ?? root.textContent
      }
      const rows = terminal.querySelector('.xterm-rows')
      const cursor = rows?.querySelector('.xterm-cursor')
      if (!cursor) {
        return null
      }
      const range = document.createRange()
      range.setStart(rows, 0)
      range.setEndBefore(cursor)
      return range.toString()
    }
    const before = key ? text() : ''
    if (before === null) {
      throw new Error('Missing terminal cursor')
    }
    const expected = before + key
    const visible = () => {
      if (key) {
        return (
          document.activeElement === focused &&
          text() === expected &&
          hit(root) &&
          (!spawn || hit(root.closest('[data-worktree-sidebar] [data-worktree-row-key]')))
        )
      }
      const attr = marker
        ? 'data-structured-agent-session-overlay-tab-id'
        : 'data-workspace-surface-id'
      const surface = document.querySelector(`[${attr}="${CSS.escape(id)}"][aria-hidden="false"]`)
      if (!surface) {
        return false
      }
      if (marker) {
        const messages = surface.querySelectorAll('[data-native-chat-message-id]')
        const last = messages.item(messages.length - 1)
        return last?.textContent.includes(marker) && hit(last)
      }
      const tab = window.__store.getState().groupsByWorktree[id]?.[0]?.activeTabId
      const chat = document.querySelector(
        `[data-structured-agent-session-overlay-tab-id="${CSS.escape(tab)}"][aria-hidden="false"]`
      )
      return (
        hit(chat?.querySelector('[data-native-chat-composer-scope]')) ||
        [...surface.querySelectorAll('[aria-hidden="false"] .xterm, .split-pane-landing')].some(hit)
      )
    }
    if (visible()) {
      throw new Error('Clock target already visible')
    }
    let start
    const { promise: done, resolve } = Promise.withResolvers()
    const event = key ? 'keydown' : 'mousedown'
    const begin = (e) => {
      if (!key || e.key === key) {
        start ??= e.timeStamp
      }
    }
    function check() {
      if (start === undefined || !visible()) {
        frame = requestAnimationFrame(check)
        return
      }
      frame = requestAnimationFrame(() => {
        if (visible()) {
          resolve(performance.now() - (spawn ? spawn - performance.timeOrigin : start))
        } else {
          check()
        }
      })
    }
    let frame = requestAnimationFrame(check)
    const cancel = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener(event, begin, true)
      clearTimeout(timer)
      resolve(null)
    }
    const timer = setTimeout(cancel, 5000)
    window.addEventListener(event, begin, true)
    return { done, cancel }
  }, target)
  try {
    await send()
    const ms = await clock.evaluate((c) => c.done)
    if (!Number.isFinite(ms)) {
      throw new Error('No painted response')
    }
    return ms
  } finally {
    await clock.evaluate((c) => c.cancel()).catch(() => {})
    await clock.dispose()
  }
}

export async function startClocks(app) {
  const page = await app.firstWindow({ timeout: 180000 })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((w) => w.webContents.setBackgroundThrottling(false))
  )
  const cdp = await page.context().newCDPSession(page)
  cdp.on('Page.screencastFrame', ({ sessionId }) =>
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  )
  const size = { maxWidth: 160, maxHeight: 100 }
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 5, ...size })
  return cdp
}

export async function startReading(page, cdp, result, spawn) {
  const row = page
    .locator('[data-worktree-sidebar] [data-worktree-row-key] [data-worktree-title-inline-rename]')
    .first()
  await row.waitFor({ timeout: 240000 })
  const owner = await page.evaluate(
    async () => (await window.api.app.desktopCoreOwner.getStatus()).appliedOwner
  )
  if (owner !== result.mode) {
    throw new Error(`Expected ${result.mode}, got ${String(owner)}`)
  }
  // A static window produces no frames. Animate a small marker until the screencast proves output.
  const frames = []
  const count = () => frames.push(Date.now())
  cdp.on('Page.screencastFrame', count)
  const { fps, end } = await page.evaluate(async () => {
    const el = document.body.appendChild(document.createElement('div'))
    el.style.cssText = 'position:fixed;top:0;width:20px;height:20px;background:black;z-index:9999'
    const { promise, resolve } = Promise.withResolvers()
    const deadline = setTimeout(resolve, 5000)
    let frame
    const ticks = []
    function tick() {
      const now = Date.now()
      ticks.push(now)
      el.style.transform = `translateX(${now % 500}px)`
      const fps = ticks.filter((t) => t > now - 1000).length
      if (now - ticks[0] >= 1000 && fps >= 55 && fps <= 65) {
        resolve()
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    await promise
    cancelAnimationFrame(frame)
    clearTimeout(deadline)
    el.remove()
    const end = Date.now()
    return { fps: ticks.filter((t) => t > end - 1000).length, end }
  })
  cdp.off('Page.screencastFrame', count)
  result.fps = fps
  result.frames = frames.filter((t) => t > end - 1000 && t <= end).length
  const note = `${result.arm} unloaded: ${fps} callbacks, ${result.frames} screencast frames in 1 s`
  if (fps < 55 || fps > 65 || result.frames < 20) {
    throw new Error(`INCOMPLETE: ${note}`)
  }
  result.notes.push(note)
  await row.dblclick()
  await page.locator('[data-worktree-title-rename-input]').press('End')
  const startMs = await timeInput(page, { key: 'x', spawn }, () => page.keyboard.type('x'))
  result.windows.start = { metrics: { startMs } }
  await page.keyboard.press('Escape')
}

export async function prepareChats(page, stub) {
  await pointClaudeAtStub(page, stub.command)
  const chats = []
  for (let i = 0; i < 4; i++) {
    const marker = crypto.randomUUID()
    // Keep all four tabs together, outside the streaming load.
    const { sessions } = await createChatBurst(page, 1, -1, `reply: Chat summary ${marker}`)
    if (!sessions.length) {
      throw new Error('Chat setup failed')
    }
    chats.push({ ...sessions[0], marker })
  }
  const targets = await page.evaluate(async (entries) => {
    const workspaceId = entries[0].worktreeId
    const waiting = new Set(entries.map((c) => c.sessionId))
    const { promise, resolve } = Promise.withResolvers()
    const sub = await window.api.runtime.subscribe(
      { method: 'agentSession.subscribeStatus', params: {} },
      ({ result }) => {
        for (const row of result?.sessions ?? [result?.session]) {
          if (row?.status === 'idle' && row.turnOutcome === 'success') {
            waiting.delete(row.sessionId)
          }
        }
        if (!waiting.size) {
          resolve()
        }
      }
    )
    const timer = setTimeout(resolve, 60000)
    try {
      await promise
    } finally {
      clearTimeout(timer)
      sub.unsubscribe()
    }
    if (waiting.size) {
      throw new Error('Chat turns did not finish')
    }
    const reply = await window.api.runtime.call({
      method: 'agentSession.sleepWorkspace',
      params: { workspaceId }
    })
    if (!reply.ok || reply.result.failures?.length) {
      throw new Error('Chat providers did not stop')
    }
    const state = () => window.__store.getState()
    state().setActiveView('terminal')
    state().setActiveWorktree(workspaceId)
    return entries.map(({ sessionId, marker }, i) => {
      const tab = state().unifiedTabsByWorktree[workspaceId]?.find((t) => t.entityId === sessionId)
      const id = tab?.id ?? `structured-agent-session-${sessionId}`
      if (!tab) {
        state().createUnifiedTab(workspaceId, 'agent-session', {
          id,
          entityId: sessionId,
          agentSessionAgent: 'claude',
          label: `Chat ${String(i + 1)}`,
          activate: i === 0
        })
      }
      return { id, marker }
    })
  }, chats)
  await page.locator(`[data-tab-id="${targets[0].id}"]`).first().click({ timeout: 10000 })
  return targets
}
