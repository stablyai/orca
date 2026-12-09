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

/** Whether any non-monitor child work is still live and blocking run settlement. */
export const hasLiveBackgroundWork = (
  children: readonly AgentChildWorkView[] | undefined
): boolean => children?.some((c) => c.kind !== 'monitor' && isLiveChildWork(c)) ?? false

/** Resolve a settled Turn 1 against live non-monitor children and unsteered wake turns rooted at Turn 1. */
export function resolveRunBackgroundWork(
  journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  sent: { itemId: string; turn: AgentJournalTurnLifecycle },
  liveChildren: readonly AgentChildWorkView[] | undefined,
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
  const active =
    chain.some((e) => e.turn.state === 'running') || hasLiveBackgroundWork(liveChildren)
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
        ? { error: structuredAgentSessionTurnFailureLine(items, last.itemId) }
        : {})
    }
  }
  return {
    outcome: 'success' as const,
    message: prose(),
    ...(active ? { backgroundTimedOut: true as const } : {})
  }
}
