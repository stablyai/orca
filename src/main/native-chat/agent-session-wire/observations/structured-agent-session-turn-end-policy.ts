import type {
  JournalObserverResult,
  JournalWorkAuthority
} from '../../agent-session-journal/status/journal-observer-read'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'

export type StructuredAgentSessionStatusState = JournalObserverResult['state']

export type StructuredAgentSessionJournalProjection = {
  epoch: string
  contextId: string | null
  sequence: number
  lastActivityAt: number
  fence: number | undefined
  /** Live authority may change without a journal row. */
  liveFence: number | null
  /** Include observed row-free/lease-free child endings in cache identity. */
  workRevision: number
  /** Stop settlement edges write no row and need an independent cache key. */
  stopRevision: number
  usageLimitCut: HostUsageLimitCut | null
  signedOutContinue?: HostUsageLimitCut | null
  state: StructuredAgentSessionStatusState
  acceptedSendKey: string
  firstInputSubmissionKey: string | null
  submissionCount: number
  stopping: boolean
  authority?: JournalWorkAuthority
  work?: JournalObserverResult['work']
}

/** A bot host's rules for a chat's settled turns: its preview skips quiet markers, and some endings
 *  are no news. */
export type StructuredAgentSessionTurnEndPolicy = {
  botSession: boolean
  quietEnd: (outcome: 'success' | 'failure', usageLimited?: boolean) => boolean
  askedOwner?: (turnId: string, startedAt?: number) => boolean
}

/** Whether its alert stays quiet: a turn that succeeded on a bot's quiet marker, or one that ended
 *  in a way its host keeps quiet (a look-around that already failed last time). Also marks turns
 *  that already notified the owner on a Needs-you item. */
export function withHostTurnEnd(
  state: StructuredAgentSessionStatusState,
  quietEnd?: (outcome: 'success' | 'failure', usageLimited?: boolean) => boolean,
  usageLimited = false,
  askedOwner?: (turnId: string, startedAt?: number) => boolean
): StructuredAgentSessionStatusState {
  const outcome = state.summary.turnOutcome
  const request = state.latestRequest
  const quiet =
    outcome === 'failure'
      ? quietEnd?.('failure', usageLimited) === true || state.repeatedMailRefusal === true
      : request?.kind === 'turn' &&
        request.outcome === 'success' &&
        (state.quietAnswer === true || quietEnd?.('success') === true)
  const asked =
    request?.kind === 'turn' &&
    request.outcome === 'success' &&
    askedOwner?.(request.id, request.startedAt) === true
  if (!quiet && !asked) {
    return state
  }
  return {
    ...state,
    ...(quiet ? { quiet: true as const } : {}),
    ...(asked ? { askedOwner: true as const } : {})
  }
}
