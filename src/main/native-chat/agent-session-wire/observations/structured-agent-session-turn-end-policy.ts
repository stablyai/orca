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
  quietEnd: (outcome: 'success' | 'failure', usageLimited?: boolean, turnId?: string) => boolean
}

/** Whether its alert stays quiet: a turn that succeeded on a bot's quiet marker, or one that ended
 *  in a way its host keeps quiet (a look-around, or a turn that already asked on a Needs-you item). */
export function withHostTurnEnd(
  state: StructuredAgentSessionStatusState,
  quietEnd?: (outcome: 'success' | 'failure', usageLimited?: boolean, turnId?: string) => boolean,
  usageLimited = false
): StructuredAgentSessionStatusState {
  const outcome = state.summary.turnOutcome
  const request = state.latestRequest
  const turnId = request?.kind === 'turn' ? request.id : undefined
  const quiet =
    outcome === 'failure'
      ? quietEnd?.('failure', usageLimited, turnId) === true || state.repeatedMailRefusal === true
      : request?.kind === 'turn' &&
        request.outcome === 'success' &&
        (state.quietAnswer === true || quietEnd?.('success', false, turnId) === true)
  return quiet ? { ...state, quiet: true } : state
}
