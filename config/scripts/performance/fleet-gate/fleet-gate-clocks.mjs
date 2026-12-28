import { createChatBurst, pointClaudeAtStub } from './fleet-gate-launch-burst.mjs'

// Stop two frames after the target appears. Read both timestamps in the window.
export async function timeInput(page, target, send) {
  const clock = await page.evaluateHandle(({ kind, id, marker, key, needle, spawn }) => {
    const selector =
      kind === 'terminal'
        ? '.xterm-rows'
        : kind === 'composer'
          ? '[data-fleet-gate-combined-composer]'
          : '[cmdk-input]'
    const root =
      kind === 'terminal'
        ? document.activeElement.closest('.xterm')?.querySelector(selector)
        : key
          ? document.querySelector(selector)
          : document.documentElement
    if (!root) {
      throw new Error('Clock target missing')
    }
    const text = () => (root.value ?? root.textContent).replace(/[\s\u200b]/g, '')
    const before = key ? text() : ''
    const visible = () => {
      if (kind === 'terminal') {
        return text().split(needle).length > before.split(needle).length
      }
      if (key) {
        return (
          text().length > before.length &&
          text().endsWith(key) &&
          (kind !== 'start' ||
            document.querySelector('[data-worktree-id]')?.getBoundingClientRect().height > 0)
        )
      }
      const attr = marker
        ? 'data-structured-agent-session-overlay-tab-id'
        : 'data-workspace-surface-id'
      const surface = document.querySelector(`[${attr}="${CSS.escape(id)}"][aria-hidden="false"]`)
      const messages = surface?.querySelectorAll('[data-native-chat-message-id]')
      const content = marker
        ? messages?.item(messages.length - 1)
        : surface?.querySelector('[data-tab-group-body-id] *')
      return Boolean(
        content &&
        (!marker ||
          (content.textContent.includes(marker) && content.getBoundingClientRect().height > 0))
      )
    }
    if (visible()) {
      throw new Error('Clock target already visible')
    }
    let start
    let finish
    const done = new Promise((resolve) => {
      finish = resolve
    })
    const event = key ? 'keydown' : 'mousedown'
    const begin = (e) => {
      if (!key || e.key === key) {
        start ??= e.timeStamp
      }
    }
    const observer = new MutationObserver(check)
    const detach = () => {
      observer.disconnect()
      window.removeEventListener(event, begin, true)
      window.removeEventListener('input', check, true)
    }
    function check() {
      if (start === undefined || !visible()) {
        return
      }
      detach()
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          finish(performance.now() - (spawn ? spawn - performance.timeOrigin : start))
        )
      )
    }
    const cancel = () => {
      detach()
      clearTimeout(timer)
      finish(null)
    }
    const timer = setTimeout(cancel, 5000)
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true
    })
    window.addEventListener(event, begin, true)
    if (key) {
      window.addEventListener('input', check, true)
    }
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

export async function startClocks(app, result, spawn, closeStartupDialogs) {
  const page = await app.firstWindow({ timeout: 180000 })
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((w) => w.webContents.setBackgroundThrottling(false))
  )
  const cdp = await page.context().newCDPSession(page)
  cdp.on('Page.screencastFrame', ({ sessionId }) =>
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  )
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 5,
    maxWidth: 160,
    maxHeight: 100
  })
  if (result.mode) {
    await page.locator('[data-worktree-id]').first().waitFor({ timeout: 240000 })
    const owner = await page.evaluate(
      async () => (await window.api.app.desktopCoreOwner.getStatus()).appliedOwner
    )
    if (owner !== result.mode) {
      throw new Error(`Expected ${result.mode}, got ${String(owner)}`)
    }
    if (!(await page.locator('[cmdk-input]').count())) {
      await closeStartupDialogs(page, result.incomplete)
      await page.locator('button[aria-label^="Search "]:visible').first().click()
    }
    await page.locator('[cmdk-input]').first().focus()
    const startMs = await timeInput(page, { kind: 'start', key: 'x', spawn }, () =>
      page.keyboard.type('x')
    )
    result.windows.start = { metrics: { startMs } }
    await page.keyboard.press('Escape')
  }
  await page.setViewportSize({ width: 1600, height: 1000 })
  return cdp
}

export async function checkFrames(page, result) {
  const intervals = await page.evaluate(async () => {
    const times = []
    for (let i = 0; i < 16; i++) {
      times.push(await new Promise(requestAnimationFrame))
    }
    return times.slice(1).map((t, i) => t - times[i])
  })
  result.fps = 1000 / intervals.sort((a, b) => a - b)[7]
  result.notes.push(`${String(result.arm)} unloaded fps ${result.fps.toFixed(1)}`)
  if (!(result.fps >= 55 && result.fps <= 65)) {
    result.incomplete.push('Expected 55–65 fps without load')
  }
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
