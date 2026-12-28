// Chat-open fleet scenario: opens persisted chats by clicking tabs and times until the last message paints.
import {
  armDomClock,
  cancelDomClock,
  chatLastMessagePredicate,
  dispatchClick,
  finishDomClock
} from './fleet-gate-clocks.mjs'
import { pointClaudeAtStub } from './fleet-gate-launch-burst.mjs'

const CHAT_OPEN_TABS = 4
const CHAT_OPEN_INTERVAL_MS = 1_000
const CHAT_OPEN_MAX_MISSED_SHARE = 0.2
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function nearestPercentile(values, p) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b)
  return s.length
    ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]
    : Number.NaN
}

/** Unmeasured setup: creates 4 persisted chats with unique final messages in one workspace, then sleeps providers. */
export async function setupChatOpen({ page, stub, dismissOverlays }) {
  if (!stub) {
    return { error: 'chat-open requires the Claude stub' }
  }
  await dismissOverlays?.(page)
  await pointClaudeAtStub(page, stub.command)
  await page.evaluate(() =>
    window.__store.getState().updateSettings({ nativeChatIdleStopMinutes: 0 })
  )
  const created = await page.evaluate(async (tabCount) => {
    const canon = (v) =>
      v === null || typeof v !== 'object'
        ? JSON.stringify(v ?? null)
        : Array.isArray(v)
          ? `[${v.map(canon).join(',')}]`
          : `{${Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, x]) => `${JSON.stringify(k)}:${canon(x)}`)
              .join(',')}}`
    const sha = async (s) =>
      [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    const list = await window.api.runtime.call({ method: 'worktree.list', params: { limit: 5000 } })
    const target = (list.result?.worktrees ?? [])
      .filter((w) => /\/wt\/wt-\d{4}$/.test(w.path))
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .at(-1)
    if (!target) {
      return { error: 'no fleet worktree available for chat-open', chats: [] }
    }
    const chats = []
    for (let i = 0; i < tabCount; i += 1) {
      const sessionId = crypto.randomUUID()
      const marker = `chat-open-last-${String(i + 1)}-${sessionId.slice(0, 6)}`
      const firstMessage = {
        clientMessageId: crypto.randomUUID(),
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: `reply: Chat ${String(i + 1)} summary [${marker}]` }]
        }
      }
      const fields = { worktree: `id:${target.id}`, agent: 'claude', firstMessage }
      const params = {
        envelope: {
          sessionId,
          clientOperationId: `${Date.now()}-${crypto.randomUUID().replaceAll('-', '')}`,
          expectedRuntimeFence: null,
          payloadFingerprint: await sha(canon({ method: 'agentSession.create', sessionId, fields }))
        },
        ...fields
      }
      const reply = await window.api.runtime
        .call({ method: 'agentSession.create', params })
        .catch(() => ({ ok: false }))
      if (reply.ok && reply.result?.ok !== false) {
        const tabId =
          reply.result?.value?.tabId ??
          reply.result?.tabId ??
          `structured-agent-session-${sessionId}`
        chats.push({ sessionId, marker, tabId, label: `Chat ${String(i + 1)}` })
      }
    }
    return { worktreeId: target.id, chats }
  }, CHAT_OPEN_TABS)
  if (created.error || created.chats.length < 2) {
    return {
      error: created.error ?? `only ${String(created.chats.length)} chat-open chats created`
    }
  }
  const sessionIds = created.chats.map((c) => c.sessionId)
  const doneCount = await page.evaluate(
    ({ ids, timeoutMs }) =>
      new Promise((resolve) => {
        const wanted = new Set(ids)
        const done = new Set()
        let sub = null
        let settled = false
        const finish = () => {
          if (!settled) {
            settled = true
            clearTimeout(timer)
            sub?.unsubscribe?.()
            resolve(done.size)
          }
        }
        const timer = setTimeout(finish, timeoutMs)
        window.api.runtime
          .subscribe({ method: 'agentSession.subscribeStatus', params: {} }, (res) => {
            const ev = res?.ok ? res.result : null
            const rows =
              ev?.type === 'snapshot' ? ev.sessions : ev?.type === 'status' ? [ev.session] : []
            for (const row of rows) {
              if (
                wanted.has(row.sessionId) &&
                row.status === 'idle' &&
                row.turnOutcome === 'success'
              ) {
                done.add(row.sessionId)
              }
            }
            if (done.size >= wanted.size) {
              finish()
            }
          })
          .then((h) => (settled ? h?.unsubscribe?.() : (sub = h)), finish)
      }),
    { ids: sessionIds, timeoutMs: 60_000 }
  )
  if (doneCount < sessionIds.length) {
    return {
      error: `chat-open setup: only ${String(doneCount)} of ${String(sessionIds.length)} chats finished`
    }
  }
  await page
    .evaluate(
      (wid) =>
        window.api.runtime.call({
          method: 'agentSession.sleepWorkspace',
          params: { workspaceId: wid }
        }),
      created.worktreeId
    )
    .catch(() => {})
  // Open the workspace and register each persisted chat tab in its tab strip.
  await page.evaluate(
    ({ wid, chats }) => {
      const state = window.__store.getState()
      if (state.activeView !== 'terminal') {
        state.setActiveView('terminal')
      }
      if (state.activeWorktreeId !== wid) {
        state.setActiveWorktree(wid)
      }
      for (let i = 0; i < chats.length; i += 1) {
        const chat = chats[i]
        const current = window.__store.getState().unifiedTabsByWorktree?.[wid] ?? []
        if (
          !current.some((t) => t.contentType === 'agent-session' && t.entityId === chat.sessionId)
        ) {
          window.__store.getState().createUnifiedTab?.(wid, 'agent-session', {
            id: chat.tabId,
            entityId: chat.sessionId,
            agentSessionAgent: 'claude',
            label: chat.label,
            activate: i === 0
          })
        }
      }
    },
    { wid: created.worktreeId, chats: created.chats }
  )
  const tabDeadline = Date.now() + 10_000
  let tabs = []
  while (Date.now() < tabDeadline) {
    tabs = await page.evaluate(({ worktreeId: wid, chats }) => {
      const unified = window.__store.getState().unifiedTabsByWorktree?.[wid] ?? []
      return chats
        .map((c) => {
          const tab = unified.find(
            (t) =>
              t.contentType === 'agent-session' && (t.entityId === c.sessionId || t.id === c.tabId)
          )
          const tabId = tab?.id ?? c.tabId
          return tabId && document.querySelector(`[data-tab-id="${CSS.escape(tabId)}"]`)
            ? { ...c, tabId }
            : null
        })
        .filter(Boolean)
    }, created)
    if (tabs.length >= created.chats.length) {
      break
    }
    await sleep(200)
  }
  if (tabs[0]) {
    await page.evaluate(
      ({ tabId, wid }) => window.__store.getState().activateTab?.(tabId, { worktreeId: wid }),
      { tabId: tabs[0].tabId, wid: created.worktreeId }
    )
  }
  await sleep(1_000)
  return tabs.length >= 2
    ? { worktreeId: created.worktreeId, chats: tabs }
    : { error: `chat-open setup: only ${String(tabs.length)} chat tabs found in workspace` }
}

/**
 * Chat-open clock: mousedown event on a chat tab -> 2nd animation frame after the chat's last message
 * is visible in the active transcript DOM.
 */
export async function openChats({ page, windowMs, setupState }) {
  if (!setupState || setupState.error || (setupState.chats?.length ?? 0) < 2) {
    const reason = setupState?.error ?? 'chat-open tabs unavailable'
    return { note: reason, undriven: reason }
  }
  const { worktreeId, chats } = setupState
  const cdp = await page.context().newCDPSession(page)
  const started = Date.now()
  const deadline = started + windowMs
  let opens = 0
  let missed = 0
  let firstError = null
  const samples = []
  try {
    while (Date.now() < deadline) {
      const activeTabId = await page.evaluate((wid) => {
        const st = window.__store.getState()
        const groups = st.groupsByWorktree?.[wid] ?? []
        return (
          (groups.find((g) => g.id === st.activeGroupIdByWorktree?.[wid]) ?? groups[0])
            ?.activeTabId ??
          st.activeTabIdByWorktree?.[wid] ??
          null
        )
      }, worktreeId)
      const candidates = chats.filter((c) => c.tabId !== activeTabId)
      const target = candidates[opens % Math.max(1, candidates.length)] ?? chats[0]
      let landed = false
      const spot = await page.evaluate((tabId) => {
        const el = document.querySelector(`[data-tab-id="${CSS.escape(tabId)}"]`)
        const r = el?.getBoundingClientRect()
        if (!el || !r || r.width <= 0 || r.height <= 0) {
          return null
        }
        const x = r.left + r.width / 2
        const y = r.top + r.height / 2
        const hit = document.elementFromPoint(x, y)
        return hit &&
          (el.contains(hit) || hit.closest(`[data-tab-id="${CSS.escape(tabId)}"]`) === el)
          ? { x, y }
          : null
      }, target.tabId)
      try {
        if (!spot) {
          throw new Error(`chat tab ${target.tabId.slice(-8)} not clickable`)
        }
        await armDomClock(page, {
          eventType: 'mousedown',
          predicate: chatLastMessagePredicate(target.tabId, target.marker),
          timeoutMs: 5_000
        })
        await dispatchClick(cdp, spot)
        samples.push((await finishDomClock(page)).ms)
        landed = true
      } catch (error) {
        await cancelDomClock(page)
        firstError ??= String(error?.message ?? error)
          .split('\n')[0]
          .trim()
          .slice(0, 200)
      }
      if (!landed) {
        missed += 1
      }
      opens += 1
      await sleep(Math.max(0, started + opens * CHAT_OPEN_INTERVAL_MS - Date.now()))
    }
  } finally {
    await cancelDomClock(page)
    await cdp.detach().catch(() => {})
  }
  const planned = Math.floor(windowMs / CHAT_OPEN_INTERVAL_MS)
  const p50 = nearestPercentile(samples, 50)
  const p95 = nearestPercentile(samples, 95)
  const fmt = (v) => (Number.isFinite(v) ? String(Math.round(v * 10) / 10) : 'NaN')
  return {
    note: `${samples.length} chat opens (p50/p95 ${fmt(p50)}/${fmt(p95)} ms)${firstError ? ` (first miss: ${firstError})` : ''}`,
    missed,
    chatOpenMs: p50,
    chatOpenP95Ms: p95,
    chatOpenSamples: samples.map((v) => Math.round(v * 10) / 10),
    undriven:
      samples.length < planned * (1 - CHAT_OPEN_MAX_MISSED_SHARE)
        ? `${samples.length} of ${planned} planned chat opens landed`
        : null
  }
}
