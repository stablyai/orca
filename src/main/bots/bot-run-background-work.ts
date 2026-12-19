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
import type { LiveBackgroundWorkListener } from '../../shared/agent-status/child-work/agent-background-work'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { awakeNow } from '../power/awake-clock'
import { awakeClock, type BackgroundRunPower } from './bot-background-run'

/** Awake-time wait cap and blocking -> clear subscription for a bot run's background work. */
export function createBackgroundWait(
  subscribe: ((fn: LiveBackgroundWorkListener, id?: string) => () => void) | undefined,
  sessionId: string,
  opts: {
    enabled: boolean
    limitMs: number
    power?: Pick<BackgroundRunPower, 'awakeNow'>
    onClear: () => void
    onExpire: () => void
  }
) {
  let cap: { expired: () => boolean; stop: () => void } | undefined
  const off =
    opts.enabled && subscribe
      ? subscribe((_, { blocking }) => !blocking && opts.onClear(), sessionId)
      : () => {}
  return {
    expired: () => cap?.expired() ?? false,
    arm: () => {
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
  journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  sent: { itemId: string; turn: AgentJournalTurnLifecycle },
  backgroundBlocking: boolean,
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
  const active = chain.some((e) => e.turn.state === 'running') || backgroundBlocking
  if (active && !capExpired) {
    return 'waiting-background' as const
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
