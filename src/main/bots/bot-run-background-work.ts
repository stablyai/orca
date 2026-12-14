import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { orchestrationMailNotice } from '../../shared/agent-session/journal/agent-session-message-source'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
} from '../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { structuredAgentSessionTurnFailureLine } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import type { LiveBackgroundWorkListener } from '../../shared/agent-status/child-work/agent-background-work'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS,
  type ConversationWorkerActivity
} from '../external-conversations/external-conversation-workers'
import { awakeNow } from '../power/awake-clock'
import { awakeClock, type BackgroundRunPower } from './bot-background-run'

export type RunBackgroundWorkState = {
  backgroundBlocking: boolean
  workerActivity: ConversationWorkerActivity
  hasUnreadOrQueuedMail: boolean
  matchedMailMessageIds: ReadonlySet<string>
  queuedContinuation?: boolean
}

export type RunBackgroundWaiting = {
  waiting: true
  turnItemId: string
  lastTurnEndedAt?: number
  workers: 'working' | 'unverifiable' | null
  tasks: boolean
}

type ArmedClock = { key: string; stop: () => void }

/** Awake-time still-waiting clocks (workers, unverifiable, tasks), clear subscription, and 10 s worker poll. */
export function createBackgroundWait(
  subscribe: ((fn: LiveBackgroundWorkListener, id?: string) => () => void) | undefined,
  sessionId: string,
  opts: {
    enabled: boolean
    power?: Pick<BackgroundRunPower, 'awakeNow'> & Partial<Pick<BackgroundRunPower, 'wallNow'>>
    maxRunningMs?: number
    maxUnverifiableMs?: number
    pollMs?: number
    onClear: () => void
    onPoll: () => void
    onStillWaiting?: (turnItemId: string) => void
  }
) {
  const maxRunning = opts.maxRunningMs ?? CONVERSATION_WORKERS_MAX_RUNNING_MS
  const maxUnverifiable = opts.maxUnverifiableMs ?? CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
  const pollMs = opts.pollMs ?? CONVERSATION_WORKERS_POLL_MS
  const power = {
    awakeNow: opts.power?.awakeNow ?? awakeNow,
    wallNow: opts.power?.wallNow ?? Date.now
  }
  const alerted = new Set<string>()
  const clocks: Record<'w' | 'u' | 't', ArmedClock | undefined> = {
    w: undefined,
    u: undefined,
    t: undefined
  }
  let pollTimer: ReturnType<typeof setInterval> | undefined
  const off =
    opts.enabled && subscribe
      ? subscribe((_, { blocking }) => !blocking && opts.onClear(), sessionId)
      : () => {}
  const alert = (id: string) => !alerted.has(id) && (alerted.add(id), opts.onStillWaiting?.(id))
  const setClock = (slot: 'w' | 'u' | 't', on: boolean, id: string, ms: number) => {
    const cur = clocks[slot]
    if (!on) {
      cur?.stop()
      clocks[slot] = undefined
      return
    }
    if (cur?.key === id) {
      return
    }
    cur?.stop()
    if (ms <= 0) {
      alert(id)
      clocks[slot] = { key: id, stop: () => {} }
      return
    }
    const done = Promise.withResolvers<void>()
    void awakeClock(power)
      .limit(done.promise, ms)
      .then((r) => r === 'timed_out' && alert(id))
    clocks[slot] = { key: id, stop: () => done.resolve() }
  }
  const clearAll = () => {
    for (const k of ['w', 'u', 't'] as const) {
      setClock(k, false, '', 0)
    }
    clearInterval(pollTimer)
    pollTimer = undefined
  }
  return {
    sync: (w: RunBackgroundWaiting | null) => {
      if (!opts.enabled || !w) {
        return clearAll()
      }
      const elapsed =
        w.lastTurnEndedAt !== undefined ? Math.max(0, power.wallNow() - w.lastTurnEndedAt) : 0
      const left = Math.max(0, maxRunning - elapsed)
      setClock('w', w.workers !== null, w.turnItemId, left)
      setClock('u', w.workers === 'unverifiable', w.turnItemId, maxUnverifiable)
      setClock('t', w.tasks, w.turnItemId, left)
      if (w.workers !== null) {
        pollTimer ??= setInterval(opts.onPoll, pollMs)
      } else {
        clearInterval(pollTimer)
        pollTimer = undefined
      }
    },
    stop: () => (clearAll(), off())
  }
}

export function isRestartContinuationBody(body: AgentJournalItemBody): boolean {
  const text =
    body.kind === 'message' && body.role === 'user' && body.from === undefined
      ? body.blocks.find((block) => block.type === 'text')?.text
      : undefined
  return (
    typeof text === 'string' &&
    (text.startsWith(AGENT_SESSION_RESTART_CONTINUATION_MESSAGE) ||
      text.startsWith(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE))
  )
}

export function resolveRunBackgroundWork(
  journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  sent: { itemId: string; turn: AgentJournalTurnLifecycle },
  state: RunBackgroundWorkState
) {
  const { items } = journal
  const steered = new Set<string>()
  const openerByTurn = new Map<string, string>()
  for (const s of journal.submissions) {
    if (s.dispatchState !== 'rejected' && s.answeredInTurn?.turnItemId) {
      steered.add(s.answeredInTurn.turnItemId)
      openerByTurn.set(s.answeredInTurn.turnItemId, agentJournalSubmissionKey(s.clientMessageId))
    }
  }
  const userItems = new Map<string, AgentJournalRenderItem>()
  const indexById = new Map<string, number>()
  items.forEach((item, i) => {
    indexById.set(item.itemId, i)
    if (isRootAgentJournalItem(item) && item.body.kind === 'message' && item.body.role === 'user') {
      userItems.set(item.itemId, item)
    }
  })
  const openerOf = (id: string, t: AgentJournalTurnLifecycle) =>
    userItems.get(t.userItemId ?? '') ?? userItems.get(openerByTurn.get(id) ?? '')
  const isRunMailBody = (body: AgentJournalItemBody) =>
    state.matchedMailMessageIds.size > 0 &&
    body.kind === 'message' &&
    Boolean(
      orchestrationMailNotice(body.from)?.messages.some((m) =>
        state.matchedMailMessageIds.has(m.messageId)
      )
    )
  const isCut = (t: AgentJournalTurnLifecycle) =>
    t.state === 'interrupted' && !readAgentJournalTurnOutcome(t)
  const sentIdx = indexById.get(sent.itemId) ?? -1
  const chain: { itemId: string; turn: AgentJournalTurnLifecycle }[] = [sent]
  const chainIds = new Set([sent.itemId])
  const openedOpeners = new Set(sent.turn.userItemId ? [sent.turn.userItemId] : [])
  let cut = isCut(sent.turn)
  for (const item of items.slice(Math.max(0, sentIdx + 1))) {
    const turn = isRootAgentJournalItem(item) ? readAgentJournalTurn(item.body) : null
    if (!turn) {
      continue
    }
    const opener = openerOf(item.itemId, turn)
    if (
      (turn.originTurnItemId !== undefined &&
        chainIds.has(turn.originTurnItemId) &&
        !steered.has(item.itemId)) ||
      (opener !== undefined && isRunMailBody(opener.body)) ||
      (cut && opener !== undefined && isRestartContinuationBody(opener.body))
    ) {
      chain.push({ itemId: item.itemId, turn })
      chainIds.add(item.itemId)
      if (turn.userItemId) {
        openedOpeners.add(turn.userItemId)
      }
      cut = isCut(turn)
    } else {
      cut = false
    }
  }
  const last = chain.at(-1)!
  const lastIdx = indexById.get(last.itemId) ?? -1
  const isUnopened = (s: AgentJournalSnapshot['submissions'][number]) =>
    s.dispatchState === 'pending' || (s.dispatchState === 'accepted' && !s.answeredInTurn)
  const pendingMail = journal.submissions.some((s) => {
    const key = agentJournalSubmissionKey(s.clientMessageId)
    const opener = userItems.get(key)
    return (
      isUnopened(s) &&
      !openedOpeners.has(key) &&
      (indexById.get(key) ?? -1) > sentIdx &&
      opener !== undefined &&
      isRunMailBody(opener.body)
    )
  })
  const pendingCont =
    cut &&
    (state.queuedContinuation === true ||
      journal.submissions.some((s) => {
        const key = agentJournalSubmissionKey(s.clientMessageId)
        const opener = userItems.get(key)
        return (
          isUnopened(s) &&
          (indexById.get(key) ?? -1) > lastIdx &&
          opener !== undefined &&
          isRestartContinuationBody(opener.body)
        )
      }))

  const workers =
    state.workerActivity === 'working' || state.workerActivity === 'unverifiable'
      ? state.workerActivity
      : null
  if (
    chain.some((e) => e.turn.state === 'running') ||
    pendingMail ||
    pendingCont ||
    state.hasUnreadOrQueuedMail ||
    state.backgroundBlocking ||
    workers !== null
  ) {
    const completed = chain.findLast((e) => e.turn.state !== 'running') ?? last
    return {
      waiting: true as const,
      turnItemId: completed.itemId,
      lastTurnEndedAt: completed.turn.completedAt ?? completed.turn.startedAt,
      workers,
      tasks: state.backgroundBlocking
    }
  }

  const replyOf = (id: string, o: AgentJournalTurnOutcome) => {
    const r = structuredAgentSessionTurnReply(items, id)
    return (o === 'success' ? r.botProse : undefined) || r.prose || ''
  }
  const lastOutcome = readAgentJournalTurnOutcome(last.turn)
  if (!lastOutcome) {
    return last.turn.state === 'interrupted'
      ? { outcome: 'failure' as const, message: '', interrupted: true as const }
      : { unavailable: 'unread' as const }
  }
  if (lastOutcome !== 'success') {
    return {
      outcome: lastOutcome,
      message: replyOf(last.itemId, lastOutcome),
      ...(lastOutcome === 'failure'
        ? { error: structuredAgentSessionTurnFailureLine(items, last.itemId) }
        : {})
    }
  }
  // A5: once the chain has a wake or continuation turn, never fall back to Turn 1's hand-off line.
  const prose =
    chain
      .slice(chain.length > 1 ? 1 : 0)
      .findLast((e) => e.turn.state !== 'running' && replyOf(e.itemId, 'success').trim().length > 0)
      ?.itemId ?? null
  return { outcome: 'success' as const, message: prose ? replyOf(prose, 'success') : '' }
}
