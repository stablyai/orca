import { createChatBurst, pointClaudeAtStub } from './fleet-gate-launch-burst.mjs'

// Stop two frames after the target appears. Read both timestamps in the window.
// oxlint-disable-next-line max-lines-per-function -- The browser clock and its cleanup travel together.
export async function timeInput(page, target, send) {
  // oxlint-disable-next-line max-lines-per-function -- Playwright serializes this callback without its module scope.
  const clock = await page.evaluateHandle(({ kind, id, marker, key, spawn }) => {
    const focused = document.activeElement
    const terminal = kind === 'terminal' ? focused.closest('.xterm') : null
    const field = spawn ? 'worktree-title-rename-input' : 'fleet-gate-combined-composer'
    const root = kind === 'terminal' ? terminal : focused.closest(`[data-${field}]`)
    if (key && !root) {
      throw new Error('Lost typing focus')
    }
    const hit = (el, box = el?.getBoundingClientRect()) => {
      if (!el?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        return false
      }
      const { x, y, width: w, height: h } = box
      // Hit testing respects the window and every clipping scroll ancestor.
      return w > 0 && h > 0 && el.contains(document.elementFromPoint(x + w / 2, y + h / 2))
    }
    const cellBox = (term, col, row) => {
      const screen = term.element.querySelector('.xterm-screen')?.getBoundingClientRect()
      if (!screen || row < 0 || row >= term.rows) {
        return null
      }
      const cellWidth = screen.width / term.cols
      const cellHeight = screen.height / term.rows
      return {
        x: screen.x + col * cellWidth,
        y: screen.y + row * cellHeight,
        width: cellWidth,
        height: cellHeight
      }
    }
    const terminalPanes = (tabId) => window.__paneManagers?.get(tabId)?.getPanes() ?? []
    const term = terminal
      ? terminalPanes(
          terminal.closest('[data-terminal-overlay-tab-id]')?.dataset.terminalOverlayTabId
        ).find((pane) => pane.terminal.element === terminal)?.terminal
      : null
    if (terminal && !term) {
      throw new Error('Missing focused terminal buffer')
    }
    const buffer = term?.buffer.active
    const wrap = buffer && buffer.cursorX === term.cols
    const col = wrap ? 0 : buffer?.cursorX
    const cursorRow = buffer && Math.min(buffer.cursorY + Number(wrap), term.rows - 1)
    const text = () => root.value ?? root.textContent
    const before = key && !term ? text() : null
    let renderedLine = null
    const render = term?.onRender(({ start, end }) => {
      const current = term.buffer.active
      const line = current.baseY + current.cursorY
      const row = line - current.viewportY
      if (start <= row && row <= end) {
        renderedLine =
          current.cursorY === cursorRow &&
          current.cursorX === col + 1 &&
          current.getLine(line)?.getCell(col)?.getChars() === key
            ? line
            : null
      }
    })
    const range = document.createRange()
    const overlay = (attr, value) =>
      document.querySelector(`[data-${attr}="${CSS.escape(value)}"][aria-hidden="false"]`)
    const workspaceSurface = () => overlay('workspace-surface-id', id)
    const activeGroup = (state) => {
      const groups = state.groupsByWorktree[id] ?? []
      return groups.length === 1
        ? groups[0]
        : groups.find((group) => group.id === state.activeGroupIdByWorktree[id])
    }
    const activeTab = (state, group) =>
      state.unifiedTabsByWorktree[id]?.find((tab) => tab.id === group?.activeTabId)
    let start
    const watchedPanes = new Map()
    const watchWorkspaceTerminals = () => {
      if (!workspaceSurface()) {
        for (const { rows } of watchedPanes.values()) {
          rows.clear()
        }
      }
      const state = window.__store.getState()
      const tab = activeTab(state, activeGroup(state))
      if (tab?.contentType !== 'terminal') {
        return
      }
      for (const { terminal: target } of terminalPanes(tab.entityId)) {
        if (watchedPanes.has(target)) {
          continue
        }
        const rows = new Map()
        const subscription = target.onRender(({ start: firstRow, end: lastRow }) => {
          const pane = overlay('terminal-overlay-tab-id', tab.entityId)
          if (
            start === undefined ||
            !workspaceSurface() ||
            !pane?.contains(target.element) ||
            !target.element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          ) {
            rows.clear()
            return
          }
          const active = target.buffer.active
          for (let row = firstRow; row <= lastRow; row++) {
            const text = active.getLine(active.viewportY + row)?.translateToString(true)
            const col = text?.search(/\S/) ?? -1
            if (col < 0) {
              rows.delete(row)
            } else {
              rows.set(row, col)
            }
          }
        })
        watchedPanes.set(target, { rows, subscription })
      }
    }
    const visible = () => {
      if (key) {
        if (document.activeElement !== focused) {
          return false
        }
        if (term) {
          if (renderedLine === null) {
            return false
          }
          const box = cellBox(term, col, renderedLine - term.buffer.active.viewportY)
          return box && hit(terminal, box)
        }
        if (text() !== before + key) {
          return false
        }
        if (spawn) {
          const ctx = document.createElement('canvas').getContext('2d')
          const style = getComputedStyle(root)
          ctx.font = style.font
          const rect = root.getBoundingClientRect()
          rect.x += root.clientLeft + Number.parseFloat(style.paddingLeft) - root.scrollLeft
          rect.x += ctx.measureText(before).width
          rect.width = ctx.measureText(key).width
          const row = root.closest('[data-worktree-sidebar] [data-worktree-row-key]')
          return hit(root, rect) && hit(row)
        }
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        let offset = before.length
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (offset < node.length) {
            range.setStart(node, offset)
            range.setEnd(node, offset + 1)
            return hit(root, range.getBoundingClientRect())
          }
          offset -= node.length
        }
        return false
      }
      const chat = 'structured-agent-session-overlay-tab-id'
      const surface = marker ? overlay(chat, id) : workspaceSurface()
      if (!surface) {
        return false
      }
      if (marker) {
        const messages = surface.querySelectorAll('[data-native-chat-message-id]')
        const last = messages.item(messages.length - 1)
        return last?.textContent.includes(marker) && hit(last)
      }
      const state = window.__store.getState()
      const group = activeGroup(state)
      if (!group?.activeTabId) {
        const body = `[data-tab-group-body-id="${CSS.escape(group?.id)}"]`
        return hit(surface.querySelector(`${body} .split-pane-landing`))
      }
      const tab = activeTab(state, group)
      if (tab?.contentType === 'terminal') {
        const pane = overlay('terminal-overlay-tab-id', tab.entityId)
        return (
          pane &&
          terminalPanes(tab.entityId).some(({ terminal: target }) => {
            if (!pane.contains(target.element)) {
              return false
            }
            for (const [row, col] of watchedPanes.get(target)?.rows ?? []) {
              const box = cellBox(target, col, row)
              if (box && hit(target.element, box)) {
                return true
              }
            }
            return false
          })
        )
      }
      return hit(
        overlay(chat, group.activeTabId)?.querySelector('[data-native-chat-composer-scope]')
      )
    }
    if ((id && !marker && !key && workspaceSurface()) || visible()) {
      render?.dispose()
      throw new Error('Clock target already visible')
    }
    let workspaceObserver
    if (id && !marker && !key) {
      // Arm retained panes before input and watch for newly mounted panes before the next frame.
      watchWorkspaceTerminals()
      workspaceObserver = new MutationObserver(watchWorkspaceTerminals)
      workspaceObserver.observe(document.body, {
        subtree: true,
        childList: true,
        attributeFilter: ['aria-hidden']
      })
    }
    const { promise: done, resolve } = Promise.withResolvers()
    const event = key ? 'keydown' : 'mousedown'
    const begin = (e) => {
      start ??= !key || e.key === key ? e.timeStamp : undefined
    }
    let seen = false
    function check() {
      const ready = start !== undefined && visible()
      if (seen && ready) {
        resolve(performance.now() - (spawn ? spawn - performance.timeOrigin : start))
        return
      }
      seen = ready
      frame = requestAnimationFrame(check)
    }
    let frame = requestAnimationFrame(check)
    const cancel = () => {
      cancelAnimationFrame(frame)
      render?.dispose()
      workspaceObserver?.disconnect()
      for (const { subscription } of watchedPanes.values()) {
        subscription.dispose()
      }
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

export async function startReading(app, page, cdp, result, spawn) {
  if (page !== (await app.firstWindow())) {
    throw new Error('INCOMPLETE: screencast window changed')
  }
  const row = page
    .locator('[data-worktree-sidebar] [data-worktree-row-key] [data-worktree-title-inline-rename]')
    .first()
  const owner = await page.evaluate(
    async () => (await window.api.app.desktopCoreOwner.getStatus()).appliedOwner
  )
  if (owner !== result.mode) {
    throw new Error(`Expected ${result.mode}, got ${String(owner)}`)
  }
  await row.dblclick({ timeout: 240000 })
  await page.locator('[data-worktree-title-rename-input]').press('End')
  const startMs = await timeInput(page, { key: 'x', spawn }, () => page.keyboard.type('x'))
  await page.keyboard.press('Escape')
  // A static window produces no frames. Animate a small marker until the screencast proves output.
  const frames = []
  const count = () => frames.push(Date.now())
  cdp.on('Page.screencastFrame', count)
  let validation
  let fps = 0
  result.frames = 0
  try {
    validation = await page.evaluateHandle(() => {
      const el = document.body.appendChild(document.createElement('div'))
      el.style.cssText = 'position:fixed;top:0;width:20px;height:20px;background:black;z-index:9999'
      const ticks = []
      let frame
      function tick() {
        const now = Date.now()
        ticks.push(now)
        el.style.transform = `translateX(${now % 500}px)`
        frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
      return {
        sample() {
          const end = Date.now()
          return {
            end,
            fps: end - ticks[0] < 1000 ? 0 : ticks.filter((t) => t > end - 1000).length
          }
        },
        cancel() {
          cancelAnimationFrame(frame)
          el.remove()
        }
      }
    })
    const deadline = Date.now() + 5000
    do {
      await new Promise((resolve) => setTimeout(resolve, 100))
      const sample = await validation.evaluate((v) => v.sample())
      fps = sample.fps
      result.frames = frames.filter((t) => t > sample.end - 1000 && t <= sample.end).length
    } while ((fps < 55 || fps > 65 || result.frames < 20) && Date.now() < deadline)
  } finally {
    cdp.off('Page.screencastFrame', count)
    if (validation) {
      await validation.evaluate((v) => v.cancel()).finally(() => validation.dispose())
    }
  }
  result.fps = fps
  const note = `${result.arm} unloaded: ${fps} callbacks, ${result.frames} screencast frames in 1 s`
  if (fps < 55 || fps > 65 || result.frames < 20) {
    throw new Error(`INCOMPLETE: ${note}`)
  }
  result.notes.push(note)
  result.windows.start = { metrics: { startMs } }
}

export async function prepareChats(page, stub) {
  await pointClaudeAtStub(page, stub.command)
  const chats = []
  for (let i = 0; i < 4; i++) {
    const marker = crypto.randomUUID()
    // Keep all four tabs together, outside the streaming load.
    const { sessions } = await createChatBurst(page, 1, -1, `reply: Chat summary ${marker}`)
    const [{ sessionId, worktreeId }] = sessions
    chats.push({ sessionId, worktreeId, marker })
  }
  const { idleLiveChatCount } = await import('./fleet-gate-chat-memory.mjs')
  const ids = chats.map((c) => c.sessionId)
  const deadline = Date.now() + 60000
  while ((await idleLiveChatCount(page, ids)).done < ids.length) {
    if (Date.now() >= deadline) {
      throw new Error('Chat turns did not finish')
    }
  }
  const targets = await page.evaluate(async (entries) => {
    const workspaceId = entries[0].worktreeId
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
