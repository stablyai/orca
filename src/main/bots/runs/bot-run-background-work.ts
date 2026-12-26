import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalSnapshot,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureLine
} from '../../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { structuredAgentSessionTurnReply } from '../../../shared/agent-session/requests/structured-agent-session-turn-reply'
import {
  hasBackgroundWorkSince,
  type LiveBackgroundWorkListener,
  type LiveBackgroundWorkSummary
} from '../../../shared/agent-status/child-work/agent-background-work'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { awakeNow } from '../../power/awake-clock'
import { awakeClock, type BackgroundRunPower } from '../automations/bot-background-run'

/** Awake-time wait cap and blocking -> clear subscription for a bot run's background work. */
export function createBackgroundWait(
  subscribe: ((fn: LiveBackgroundWorkListener, id?: string) => () => void) | undefined,
  sessionId: string,
  opts: {
    enabled: boolean
    limitMs: number
    power?: Pick<BackgroundRunPower, 'awakeNow'>
    onChange: (shouldWake: boolean) => void
    onExpire: () => void
  }
) {
  let waiting: { since: AgentJournalCursor | undefined } | undefined
  let cap: { expired: () => boolean; stop: () => void } | undefined
  const off =
    opts.enabled && subscribe
      ? subscribe((_, work) => {
          // A new blocker invalidates a read in flight even when it cannot wake a waiting run.
          opts.onChange(!!waiting && !hasBackgroundWorkSince(work, waiting.since))
        }, sessionId)
      : () => {}
  return {
    expired: () => cap?.expired() ?? false,
    /** Holds for work first seen since the run's turn opened; an unknown opening holds for all. */
    arm: (since: AgentJournalCursor | undefined) => {
      waiting = { since }
      if (cap) {
        return
      }
      const clock = awakeClock(opts.power ?? { awakeNow })
      const done = Promise.withResolvers<void>()
      cap = { expired: () => clock.awakeFor() >= opts.limitMs, stop: () => done.resolve() }
      void clock.limit(done.promise, opts.limitMs).then((r) => r === 'timed_out' && opts.onExpire())
    },
    stop: () => (cap?.stop(), off())
  }
}

/** Resolve a settled Turn 1 against live background work and unsteered wake turns rooted at Turn 1. */
export function resolveRunBackgroundWork(
  journal: Pick<AgentJournalSnapshot, 'cursor' | 'items' | 'submissions'>,
  sent: { itemId: string; turn: AgentJournalTurnLifecycle },
  liveWork: readonly (LiveBackgroundWorkSummary | undefined)[],
  capExpired: boolean,
  closedItsChat = false
) {
  if (!closedItsChat && liveWork.some((work) => work?.interruptedFor?.has(sent.itemId))) {
    return { outcome: 'failure' as const, message: '', interrupted: true as const }
  }
  const { items } = journal
  const steered = new Set(
    journal.submissions.flatMap((s) =>
      s.dispatchState !== 'rejected' && s.answeredInTurn?.turnItemId
        ? [s.answeredInTurn.turnItemId]
        : []
    )
  )
  // Its words answer other requests too, so they are never this run's result.
  const isMixed = ({ itemId, turn }: typeof sent) =>
    !closedItsChat &&
    itemId !== sent.itemId &&
    turn.answeredTurnItemIds?.includes(sent.itemId) === true
  const chain = [
    sent,
    ...items.flatMap((item) => {
      const turn = isRootAgentJournalItem(item) ? readAgentJournalTurn(item.body) : null
      const wake = turn?.originTurnItemId === sent.itemId && !steered.has(item.itemId)
      return turn && (wake || isMixed({ itemId: item.itemId, turn }))
        ? [{ itemId: item.itemId, turn }]
        : []
    })
  ]
  const replyOf = (id: string, o: AgentJournalTurnOutcome) => {
    const r = structuredAgentSessionTurnReply(items, id)
    return (o === 'success' ? r.botProse : undefined) || r.prose || ''
  }
  const success = () => {
    for (const entry of chain.toReversed()) {
      if (entry.turn.state === 'running') {
        continue
      }
      if (isMixed(entry)) {
        const answered = readAgentJournalTurnOutcome(entry.turn) !== null
        return { unavailable: answered ? ('shared' as const) : ('unattributed' as const) }
      }
      const text = replyOf(entry.itemId, 'success')
      if (text.trim()) {
        return { outcome: 'success' as const, message: text }
      }
    }
    return { outcome: 'success' as const, message: '' }
  }
  // A helper that was already working may be working for this run once it is messaged, so all work holds.
  const messagedHelper = items.some(
    ({ body, turnScope }) =>
      body.kind === 'tool-call' &&
      body.name === 'SendMessage' &&
      turnScope?.kind === 'turn' &&
      chain.some((e) => e.itemId === turnScope.turnItemId)
  )
  // The journal's order, unlike the clock, can't put work the turn started before it.
  const opened = messagedHelper ? undefined : items.find((item) => item.itemId === sent.itemId)
  const waitingSince = opened && { epoch: journal.cursor.epoch, sequence: opened.sequence }
  const active =
    chain.some((e) => e.turn.state === 'running') ||
    liveWork.some(
      (work) => hasBackgroundWorkSince(work, waitingSince) || work?.owedTo?.has(sent.itemId)
    )
  if (active && !capExpired) {
    return { waitingSince }
  }
  const last = chain.at(-1)!
  const lastOutcome =
    chain.length > 1 && last.turn.state !== 'running'
      ? readAgentJournalTurnOutcome(last.turn)
      : null
  if (lastOutcome && lastOutcome !== 'success') {
    return {
      outcome: lastOutcome,
      message: isMixed(last) ? '' : replyOf(last.itemId, lastOutcome),
      ...(lastOutcome === 'failure'
        ? {
            error: structuredAgentSessionTurnFailureLine(items, last.itemId),
            providerDetail: structuredAgentSessionTurnFailureDetail(items, last.itemId)
          }
        : {})
    }
  }
  const ended = success()
  return active && 'outcome' in ended ? { ...ended, backgroundTimedOut: true as const } : ended
}
