// Hands a closed, deleted, or replaced bot side chat's active Runs and waits back to Home Chat.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { BOT_ITEM_OPEN_STATUSES } from '../../shared/bots/bot-items'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../runtime/orchestration/db/messages/message-orca-provenance'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { handOverCoordinatorChatRuns } from '../runtime/orchestration/db/runs/run-coordinator-handover'
import { isBotBackgroundRun } from './bot-background-run-records'
import type { BotItemRecord } from './bot-items-schema'
import { botOfSession } from './bot-session-tabs'

export { BOT_SIDE_CHAT_NOTICE_SENDER }
const LIMIT = 10
const EMPTY = { handedOver: false, targetSessionId: null, notified: false } as const
const J = 'IN (SELECT value FROM json_each(?))'
const suppressed = new Map<string, number>()

const strCol = (row: unknown, key: string) => {
  const v = row && typeof row === 'object' ? Object.getOwnPropertyDescriptor(row, key)?.value : null
  return typeof v === 'string' ? v : null
}
const toOrcaId = (id: string | null | undefined): OrcaSessionId | null =>
  id && isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : null
const rootOf = (id: string) => toOrcaId(id) ?? id
const clip = (s: string | null | undefined, max = 80) => {
  const t = s?.replace(/\s+/g, ' ').trim()
  return !t ? null : t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export const isBotHandoverSuppressed = (botId: string): boolean => suppressed.has(botId)
export async function withoutBotHandover<T>(botId: string, fn: () => Promise<T>): Promise<T> {
  suppressed.set(botId, (suppressed.get(botId) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    const n = (suppressed.get(botId) ?? 1) - 1
    void (n <= 0 ? suppressed.delete(botId) : suppressed.set(botId, n))
  }
}

export function prepareClosingBotSideChatHandover(
  host: StructuredAgentSessionHost,
  sessionId: string,
  rt?: Partial<OrcaRuntimeService>,
  skip?: boolean
): (() => Promise<unknown>) | null {
  const bot =
    !skip && rt?.bots && rt.getOrchestrationDb ? botOfSession(rt.bots, sessionId, host) : null
  const rec = bot ? host.deps.store.getConversation(sessionId) : null
  const root = bot ? toOrcaId(sessionId) : null
  const isHome = Boolean(bot?.chatSessionId && rootOf(bot.chatSessionId) === root)
  const isBg = Boolean(rt?.lookAround && isBotBackgroundRun(rt.lookAround, rec ?? { sessionId }))
  if (!bot || !root || isHome || isBg || suppressed.has(bot.id)) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: production callers pass full runtime.
  const full = rt as OrcaRuntimeService
  const opts = {
    sessionIds: [sessionId],
    chatId: root,
    chatTitle: rec?.conversationName ?? null,
    reason: 'closed' as const
  }
  return () =>
    host.hasSession(sessionId) ||
    host.reads.agentStarting(sessionId) ||
    host.reads.startWindingDown(sessionId)
      ? Promise.resolve(EMPTY)
      : handOverBotChatToHome(full, bot, opts)
}

function unbindFinishedRuns(
  db: OrchestrationDb,
  ids: readonly string[],
  from: readonly OrcaSessionId[]
) {
  if (!ids.length || !from.length) {
    return
  }
  const sql = `UPDATE runs SET coordinator_handle = NULL, coordinator_pane_key = NULL, coordinator_orca_session_id = NULL, coordinator_orca_session_id_generation = NULL, consumer_generation = consumer_generation + 1, updated_at = datetime('now') WHERE id ${J} AND coordinator_orca_session_id ${J} RETURNING id`
  const changed = runLifecycleWriteTransaction(db.db, 'unbind_finished_bot_runs', () =>
    db.db
      .prepare(sql)
      .all(JSON.stringify(ids), JSON.stringify(from))
      .flatMap((row) => {
        const id = strCol(row, 'id')
        void (id && db.fenceUnacknowledgedMailboxDeliveries(`run:${id}`))
        return id ? [`run:${id}`] : []
      })
  )
  if (changed.length) {
    db.crewChanges.notify(
      Object.assign(new Set(['topology'] as const), { trafficAddresses: new Set(changed) })
    )
  }
}

function readSideChatRuns(db: OrchestrationDb, from: readonly OrcaSessionId[]) {
  const bound = [
    ...new Set(
      from.flatMap((orcaSessionId) =>
        db
          .runsBoundToCoordinator({ orcaSessionId, paneKey: null, terminalHandle: null })
          .map((r) => r.id)
      )
    )
  ]
  if (!bound.length) {
    return {
      runIds: [] as string[],
      finished: [] as string[],
      workers: [] as { id: string; title: string | null }[]
    }
  }
  const rj = JSON.stringify(bound)
  const mj = JSON.stringify(bound.map((id) => `run:${id}`))
  const sql = `SELECT DISTINCT run_id FROM dispatch_contexts WHERE run_id ${J} AND status IN ('pending', 'dispatched') UNION SELECT DISTINCT run_id FROM remote_dispatches WHERE run_id ${J} AND status IN ('pending', 'dispatched') AND task_settled_here = 0 UNION SELECT DISTINCT l.run_id FROM remote_run_links l JOIN remote_placements rp ON rp.conversation_id = l.conversation_id WHERE l.run_id ${J} AND l.state = 'open' AND rp.state = 'reserved' UNION SELECT DISTINCT run_id FROM tasks WHERE run_id ${J} AND status IN ('pending', 'ready', 'dispatched', 'blocked') UNION SELECT DISTINCT run_id FROM decision_gates WHERE run_id ${J} AND status = 'pending' UNION SELECT DISTINCT substr(to_handle, 5) AS run_id FROM messages WHERE to_handle ${J} AND read = 0 AND delivery_contract = 'current_delivery' UNION SELECT DISTINCT run_id FROM question_threads WHERE run_id ${J} AND status = 'pending' UNION SELECT DISTINCT run_id FROM remote_owned_questions WHERE run_id ${J} AND ended IS NULL UNION SELECT DISTINCT substr(m.from_handle, 5) AS run_id FROM messages m JOIN bot_requests br ON br.message_id = m.id WHERE m.from_handle ${J} AND m.type <> 'heartbeat' AND m.type IN ('question', 'handoff') AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = br.message_id)`
  const runIds = db.db
    .prepare(sql)
    .all(rj, rj, rj, rj, rj, mj, rj, rj, mj)
    .flatMap((row) => strCol(row, 'run_id') ?? [])
  const active = new Set(runIds)
  const t = `COALESCE(NULLIF(TRIM(t.display_name), ''), NULLIF(TRIM(t.task_title), ''))`
  const wSql = `SELECT d.id AS id, ${t} AS title FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id AND t.run_id = d.run_id WHERE d.run_id ${J} AND d.status IN ('pending', 'dispatched') UNION ALL SELECT rd.dispatch_id AS id, ${t} AS title FROM remote_dispatches rd LEFT JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id WHERE rd.run_id ${J} AND rd.status IN ('pending', 'dispatched') AND rd.task_settled_here = 0 LIMIT ?`
  const aj = JSON.stringify(runIds)
  const workers = runIds.length
    ? db.db
        .prepare(wSql)
        .all(aj, aj, LIMIT)
        .flatMap((row) =>
          strCol(row, 'id') ? [{ id: strCol(row, 'id')!, title: clip(strCol(row, 'title')) }] : []
        )
    : []
  return { runIds, finished: bound.filter((id) => !active.has(id)), workers }
}

async function retargetAutos(
  rt: OrcaRuntimeService,
  autos: ReturnType<NonNullable<OrcaRuntimeService['listAutomations']>>
) {
  for (const a of autos) {
    if (a.bot?.chat && rt.updateAutomation) {
      const { chat: _drop, ...bot } = a.bot
      await rt
        .updateAutomation(a.id, { bot })
        .catch((e: unknown) => console.warn('[bots] retarget failed', a.id, e))
    }
  }
}

export async function handOverBotChatToHome(
  rt: OrcaRuntimeService,
  bot: Bot,
  input: {
    sessionIds: readonly string[]
    chatId?: string
    chatTitle?: string | null
    reason: 'deleted' | 'closed' | 'replaced'
    targetSessionId?: string
  }
) {
  try {
    const raw = input.chatId ? [...input.sessionIds, input.chatId] : input.sessionIds
    const fromIds = [
      ...new Set(raw.flatMap((id) => (isOrcaSessionId(id) ? [canonicalOrcaSessionId(id), id] : [])))
    ]
    const chatId = input.chatId ? rootOf(input.chatId) : (fromIds[0] ?? '')
    if (suppressed.has(bot.id) || !chatId) {
      return EMPTY
    }
    const { reason, chatTitle, targetSessionId: tgt } = input
    const isRep = reason === 'replaced'
    const db = rt.getOrchestrationDb()
    const matchIds = new Set<string>([...fromIds, chatId])
    const move = (to: OrcaSessionId) =>
      fromIds.filter((f) => f !== to && handOverCoordinatorChatRuns(db, f, to)).length > 0
    const autosOf = () =>
      (rt.listAutomations?.() ?? []).filter(
        (a) =>
          a.bot?.botId === bot.id &&
          a.bot.runsIn === 'chat' &&
          matchIds.has(a.bot.chat?.sessionId ?? '')
      )
    const isHome = Boolean(bot.chatSessionId && rootOf(bot.chatSessionId) === chatId)
    let target = toOrcaId(tgt)
    let runs: ReturnType<typeof readSideChatRuns>
    let handedOver = false
    let items: BotItemRecord[] = []
    let totalItems = 0
    if (isRep && target) {
      runs = readSideChatRuns(db, fromIds)
      unbindFinishedRuns(db, runs.finished, fromIds)
      handedOver = runs.runIds.length > 0 && move(target)
    } else {
      const store = !isRep ? await rt.botItems?.existingStore?.().catch(() => null) : null
      const chatIds = [...matchIds]
      const listed = await store
        ?.list({ botId: bot.id, statuses: BOT_ITEM_OPEN_STATUSES, chatIds, limit: LIMIT })
        .catch(() => null)
      if (suppressed.has(bot.id)) {
        return EMPTY
      }
      items = listed?.items ?? []
      totalItems = listed
        ? BOT_ITEM_OPEN_STATUSES.reduce((n, s) => n + (listed.counts[s] ?? 0), 0)
        : 0
      runs = readSideChatRuns(db, fromIds)
      const autos = autosOf()
      if (!runs.runIds.length && !items.length && !autos.some((a) => a.enabled)) {
        void ((isRep || !isHome) && unbindFinishedRuns(db, runs.finished, fromIds))
        await retargetAutos(rt, autos)
        return EMPTY
      }
      if (tgt === undefined) {
        const mod = await import('./bot-mail-chat')
        const ensured = await mod.botHomeMailSession(rt, bot).catch(() => null)
        // Fall back to saved Home id so transient Home-open errors never strand SQLite custody.
        target = toOrcaId(ensured) ?? (isRep ? null : toOrcaId(bot.chatSessionId))
        runs = readSideChatRuns(db, fromIds)
      }
      if (suppressed.has(bot.id)) {
        return EMPTY
      }
      void ((isRep || !isHome) && unbindFinishedRuns(db, runs.finished, fromIds))
      if (!target || (!isRep && rootOf(target) === chatId)) {
        void (!target && (isRep || !isHome) && (await retargetAutos(rt, autos)))
        return { handedOver: false, targetSessionId: target, notified: false }
      }
      handedOver = runs.runIds.length > 0 && move(target)
    }
    const matched = autosOf()
    const activeAutos = matched.filter((a) => a.enabled)
    const to = formatOrcaSessionAddress(target)
    const sentSql = `SELECT 1 FROM messages WHERE to_handle = ? AND from_handle = ? AND read = 0 AND json_valid(payload) AND json_extract(payload, '$.sideChatHandover') = ? LIMIT 1`
    let notified = false
    if (
      (runs.runIds.length || items.length || activeAutos.length) &&
      !db.db.prepare(sentSql).get(to, BOT_SIDE_CHAT_NOTICE_SENDER, chatId)
    ) {
      try {
        const runIds = [...runs.runIds].sort()
        const label = clip(chatTitle) ? `"${clip(chatTitle)}" (chat:${chatId})` : `chat:${chatId}`
        const extra = totalItems > items.length ? ` (+${totalItems - items.length} more)` : ''
        const fmtItem = (x: BotItemRecord) =>
          `#${x.number}${clip(x.title) ? ` "${clip(x.title)}"` : ''} (${x.status === 'working' ? 'in progress' : x.status.replace('_', ' ')})`
        const fmtWorker = (w: { id: string; title: string | null }) =>
          w.title ? `dispatch:${w.id} ("${w.title}")` : `dispatch:${w.id}`
        const wLine = runs.workers.length
          ? `Active workers: ${runs.workers.map(fmtWorker).join(', ')}.`
          : runs.runIds.length
            ? `Handed over ${runIds.length} active ${runIds.length === 1 ? 'Run' : 'Runs'} with pending worker mail or questions.`
            : ''
        const lead = isRep
          ? `Your previous Home Chat (${label}) was replaced. Its active orchestration Runs and chat-bound waits were handed over here.`
          : `Side chat ${label} was ${reason}. Orca handed its custody over to Home Chat, so worker reports, item mail, and linked waits now route here.`
        const aLine = activeAutos.length
          ? `Active waits/automations routed here: ${activeAutos.map((a) => `"${clip(a.name) ?? a.id}"`).join(', ')}.`
          : ''
        const iLine = items.length ? `Open items: ${items.map(fmtItem).join(', ')}${extra}.` : ''
        const body = [lead, iLine, wLine, aLine].filter(Boolean).join('\n')
        const subject = isRep
          ? 'Inherited active work from replaced Home Chat'
          : `Side chat ${clip(chatTitle, 50) ? `"${clip(chatTitle, 50)}"` : chatId.slice(0, 8)} ${reason === 'deleted' ? 'was deleted' : 'closed'}`
        const payload = JSON.stringify({
          sideChatHandover: chatId,
          botId: bot.id,
          reason,
          runIds,
          dispatchIds: runs.workers.map((w) => w.id),
          itemNumbers: items.map((i) => i.number).sort((a, b) => a - b),
          automationIds: activeAutos.map((a) => a.id)
        })
        db.insertMessage({
          id: `msg_sidehandover_${randomUUID()}`,
          from: BOT_SIDE_CHAT_NOTICE_SENDER,
          to,
          type: 'status',
          priority: 'normal',
          subject,
          body,
          payload,
          orcaAuthored: 'side-chat-notice'
        })
        rt.notifyMessageArrived?.(to, 'status')
        notified = true
      } catch (e) {
        console.warn('[bots] could not post side-chat handover notice', e)
      }
    }
    await retargetAutos(rt, matched)
    return { handedOver, targetSessionId: target, notified }
  } catch (e) {
    console.warn('[bots] could not hand over closed bot chat work to Home Chat', e)
    return EMPTY
  }
}
