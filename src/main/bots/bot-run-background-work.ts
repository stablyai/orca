import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalSnapshot,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureLine
} from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import type { LiveBackgroundWorkSignal } from '../../shared/agent-status/child-work/agent-background-work'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { awakeNow } from '../power/awake-clock'
import { awakeClock, type BackgroundRunPower } from './bot-background-run'

/** Awake-time wait cap and blocking -> clear subscription for the background work a bot run started. */
export function createBackgroundWait(
  reads:
    | {
        readBackgroundWork?: LiveBackgroundWorkSignal['read']
        subscribeBackgroundWork?: LiveBackgroundWorkSignal['subscribe']
      }
    | undefined,
  sessionId: string,
  opts: {
    enabled: boolean
    limitMs: number
    power?: Pick<BackgroundRunPower, 'awakeNow'>
    onClear: (waiting: boolean) => void
    onExpire: () => void
  }
) {
  let cap: { expired: () => boolean; stop: () => void } | undefined
  let waitingTurnItemIds: readonly string[] | undefined
  const changed = (): void => {
    const waiting = waitingTurnItemIds !== undefined
    if (!waiting || !reads?.readBackgroundWork?.(sessionId, waitingTurnItemIds).blocking) {
      opts.onClear(waiting)
    }
  }
  const off = opts.enabled ? reads?.subscribeBackgroundWork?.(changed, sessionId) : undefined
  return {
    expired: () => cap?.expired() ?? false,
    waitFor: (turnItemIds: readonly string[] | undefined) => {
      waitingTurnItemIds = turnItemIds
      if (cap || turnItemIds === undefined) {
        return
      }
      const clock = awakeClock(opts.power ?? { awakeNow })
      const done = Promise.withResolvers<void>()
      cap = { expired: () => clock.awakeFor() >= opts.limitMs, stop: () => done.resolve() }
      void clock.limit(done.promise, opts.limitMs).then((r) => r === 'timed_out' && opts.onExpire())
    },
    stop: () => (cap?.stop(), off?.())
  }
}

/** The turns whose background work holds the run: its own, and any the agent opened by itself
 *  without a known origin, since that may be the run's. */
function runWorkTurnItemIds(
  items: AgentJournalSnapshot['items'],
  sentTurnItemId: string
): string[] {
  const unattributed = items.filter((item) => {
    const turn = isRootAgentJournalItem(item) ? readAgentJournalTurn(item.body) : null
    // A turn no message opened is anchored to its own row.
    return turn?.userItemId === item.itemId && turn.originTurnItemId === undefined
  })
  return [sentTurnItemId, ...unattributed.map((item) => item.itemId)]
}

/** Resolve a settled Turn 1 against live background work and unsteered wake turns rooted at Turn 1. */
export function resolveRunBackgroundWork(
  journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  sent: { itemId: string; turn: AgentJournalTurnLifecycle },
  backgroundBlocking: (turnItemIds: readonly string[]) => boolean,
  capExpired: boolean
) {
  const { items } = journal
  const steered = new Set(
    journal.submissions.flatMap((s) =>
      s.dispatchState !== 'rejected' && s.answeredInTurn?.turnItemId
        ? [s.answeredInTurn.turnItemId]
        : []
    )
  )
  const chain = [
    sent,
    ...items.flatMap((item) => {
      const turn = isRootAgentJournalItem(item) ? readAgentJournalTurn(item.body) : null
      return turn?.originTurnItemId === sent.itemId && !steered.has(item.itemId)
        ? [{ itemId: item.itemId, turn }]
        : []
    })
  ]
  const replyOf = (id: string, o: AgentJournalTurnOutcome) => {
    const r = structuredAgentSessionTurnReply(items, id)
    return (o === 'success' ? r.botProse : undefined) || r.prose || ''
  }
  const prose = () => {
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const entry = chain[i]
      if (!entry || entry.turn.state === 'running') {
        continue
      }
      const text = replyOf(entry.itemId, 'success')
      if (text.trim()) {
        return text
      }
    }
    return ''
  }
  const waitingTurnItemIds = runWorkTurnItemIds(items, sent.itemId)
  const active =
    chain.some((e) => e.turn.state === 'running') || backgroundBlocking(waitingTurnItemIds)
  if (active && !capExpired) {
    return { waitingTurnItemIds }
  }
  const last = chain.at(-1)!
  const lastOutcome =
    chain.length > 1 && last.turn.state !== 'running'
      ? readAgentJournalTurnOutcome(last.turn)
      : null
  if (lastOutcome && lastOutcome !== 'success') {
    return {
      outcome: lastOutcome,
      message: replyOf(last.itemId, lastOutcome),
      ...(lastOutcome === 'failure'
        ? {
            error: structuredAgentSessionTurnFailureLine(items, last.itemId),
            providerDetail: structuredAgentSessionTurnFailureDetail(items, last.itemId)
          }
        : {})
    }
  }
  return {
    outcome: 'success' as const,
    message: prose(),
    ...(active ? { backgroundTimedOut: true as const } : {})
  }
}
