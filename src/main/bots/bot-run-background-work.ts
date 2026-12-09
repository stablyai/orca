import type { AgentSessionSubscribeEvent } from '../../shared/agent-session/agent-session-wire'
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

/** Whether any non-monitor child work is still live and blocking run settlement. */
export const hasLiveBackgroundWork = (
  children: readonly AgentChildWorkView[] | undefined
): boolean => children?.some((c) => c.kind !== 'monitor' && isLiveChildWork(c)) ?? false

/** Whether a subscribe event reports live non-monitor child work, or undefined if omitted. */
export function backgroundEventBlocking(
  event: Exclude<AgentSessionSubscribeEvent, { type: 'end' }>
): boolean | undefined {
  const bg =
    event.backgroundTasks === undefined && event.type !== 'batch'
      ? event.page?.backgroundTasks
      : event.backgroundTasks
  return bg === undefined ? undefined : hasLiveBackgroundWork(bg?.children)
}

export type BackgroundWaitCap = { expired: () => boolean; stop: () => void }

/** Awake-time cap for holding an automation run on background work. */
function createBackgroundWaitCap(
  limitMs: number,
  power: Pick<BackgroundRunPower, 'awakeNow'> | undefined,
  onTimeout: () => void
): BackgroundWaitCap {
  const clock = awakeClock(power ?? { awakeNow })
  const done = Promise.withResolvers<void>()
  void clock.limit(done.promise, limitMs).then((res) => res === 'timed_out' && onTimeout())
  return { expired: () => clock.awakeFor() >= limitMs, stop: () => done.resolve() }
}

export type BackgroundWaitOptions = {
  power?: Pick<BackgroundRunPower, 'awakeNow'>
  backgroundWaitLimitMs?: number
}

/** Tracks post-turn background-work hold wakes, closing clear-before-wait races. */
export function createBackgroundWaitTracker(
  enabled: boolean,
  options: BackgroundWaitOptions | undefined,
  readChildWork: () => readonly AgentChildWorkView[] | undefined,
  onTimeout: () => void
) {
  const limitMs = options?.backgroundWaitLimitMs ?? 30 * 60 * 1000
  let waiting = false
  let lastBlocking: boolean | undefined
  let cap: BackgroundWaitCap | undefined
  return {
    expired: () => cap?.expired() ?? false,
    stop: () => cap?.stop(),
    onEvent: (event: Exclude<AgentSessionSubscribeEvent, { type: 'end' }>): boolean => {
      const blocking = backgroundEventBlocking(event)
      if (event.type === 'snapshot' || event.type === 'reset') {
        lastBlocking = blocking
        return false
      }
      const cleared = enabled && waiting && blocking === false && lastBlocking !== false
      lastBlocking = blocking ?? lastBlocking
      return cleared
    },
    /** Returns true when a live child already cleared before waiting started and the loop must re-read now. */
    enterWait: (childLive: boolean): boolean => {
      waiting = true
      if (childLive) {
        lastBlocking = true
        if (!hasLiveBackgroundWork(readChildWork())) {
          return true
        }
      }
      cap ??= createBackgroundWaitCap(limitMs, options?.power, onTimeout)
      return false
    },
    leaveWait: (): void => {
      waiting = false
    }
  }
}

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
  const childLive = hasLiveBackgroundWork(liveChildren)
  const active = chain.some((e) => e.turn.state === 'running') || childLive
  if (active && !capExpired) {
    return childLive ? ('waiting-background-child' as const) : ('waiting-background' as const)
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
