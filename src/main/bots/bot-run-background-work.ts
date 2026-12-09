import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalSnapshot,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnFailureLine } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { isLiveChildWork } from '../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { AgentChildWorkView } from '../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { awakeNow } from '../power/awake-clock'
import { awakeClock, type BackgroundRunPower } from './bot-background-run'

/** Max awake time a run waits for background work after Turn 1 settles. */
export const BACKGROUND_WORK_WAIT_LIMIT_MS = 30 * 60 * 1000

const isActiveBgChild = (c: AgentChildWorkView): boolean =>
  c.membership === 'live' && c.kind !== 'monitor' && isLiveChildWork(c)

export const bgChildSignature = (children?: readonly AgentChildWorkView[]): string => {
  const ids = children?.filter(isActiveBgChild).map((c) => c.id)
  return ids?.length ? JSON.stringify(ids.sort()) : ''
}

export function startBackgroundWaitCap(
  options:
    | { power?: Pick<BackgroundRunPower, 'awakeNow'>; backgroundWaitLimitMs?: number }
    | undefined,
  onExpire: () => void
) {
  const limitMs = options?.backgroundWaitLimitMs ?? BACKGROUND_WORK_WAIT_LIMIT_MS
  const clock = awakeClock(options?.power ?? { awakeNow })
  const done = Promise.withResolvers<void>()
  let expired = false
  void clock.limit(done.promise, limitMs).then((res) => {
    if (res === 'timed_out') {
      expired = true
      onExpire()
    }
  })
  return { expired: () => expired || clock.awakeFor() >= limitMs, stop: () => done.resolve() }
}

export async function resolveRunBackgroundWork(
  journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  sent: { itemId: string; turn: AgentJournalTurnLifecycle },
  liveChildren: readonly AgentChildWorkView[] | undefined,
  asking: (turnItemId: string) => Promise<'question' | 'permission' | null>,
  capExpired: boolean
) {
  const { items } = journal
  const replyText = (turnItemId: string, o: AgentJournalTurnOutcome): string => {
    const r = structuredAgentSessionTurnReply(items, turnItemId)
    return (o === 'success' ? r.botProse : undefined) || r.prose || ''
  }
  const chain = unsteeredDescendantTurns(journal, sent)
  const last = chain.at(-1)!
  const lastOutcome = readAgentJournalTurnOutcome(last.turn)
  const active =
    chain.some((e) => e.turn.state === 'running') ||
    (liveChildren?.some(isActiveBgChild) ?? false) ||
    (chain.length > 1 && lastOutcome === 'success' && (await asking(last.itemId)) !== null)
  const latestProse = () =>
    chain
      .toReversed()
      .map((e) => (e.turn.state === 'running' ? '' : replyText(e.itemId, 'success')))
      .find((t) => t.trim().length > 0) ?? ''
  if (active) {
    return capExpired
      ? { outcome: 'success' as const, message: latestProse(), backgroundTimedOut: true as const }
      : ('waiting-background' as const)
  }
  if (chain.length > 1 && lastOutcome && lastOutcome !== 'success') {
    return {
      outcome: lastOutcome,
      message: replyText(last.itemId, lastOutcome),
      ...(lastOutcome === 'failure'
        ? { error: structuredAgentSessionTurnFailureLine(items, last.itemId) }
        : {})
    }
  }
  const msg = chain.length > 1 && lastOutcome === 'success' ? replyText(last.itemId, 'success') : ''
  return { outcome: 'success' as const, message: msg.trim().length > 0 ? msg : latestProse() }
}

function unsteeredDescendantTurns(
  journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  root: { itemId: string; turn: AgentJournalTurnLifecycle }
) {
  const chain = [root]
  const start = journal.items.findIndex((item) => item.itemId === root.itemId)
  if (start === -1 || start === journal.items.length - 1) {
    return chain
  }
  const rejected = new Set(
    journal.submissions
      .filter((s) => s.dispatchState === 'rejected')
      .map((s) => agentJournalSubmissionKey(s.clientMessageId))
  )
  const steered = new Set(
    journal.submissions.flatMap((s) =>
      s.dispatchState !== 'rejected' && s.answeredInTurn?.turnItemId
        ? [s.answeredInTurn.turnItemId]
        : []
    )
  )
  const later: (typeof root)[] = []
  for (let i = start + 1; i < journal.items.length; i += 1) {
    const item = journal.items[i]
    if (!item || !isRootAgentJournalItem(item)) {
      continue
    }
    if (
      item.body.kind === 'message' &&
      item.body.role === 'user' &&
      item.turnScope?.kind === 'turn' &&
      !rejected.has(item.itemId)
    ) {
      steered.add(item.turnScope.turnItemId)
    }
    const turn = readAgentJournalTurn(item.body)
    if (turn?.originTurnItemId && !turn.steered) {
      later.push({ itemId: item.itemId, turn })
    }
  }
  const ids = new Set([root.itemId])
  for (const entry of later) {
    if (ids.has(entry.turn.originTurnItemId!) && !steered.has(entry.itemId)) {
      chain.push(entry)
      ids.add(entry.itemId)
    }
  }
  return chain
}
