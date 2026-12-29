import type {
  AgentSessionRestartFailure,
  AgentSessionRestartOffer
} from '#shared/agent-session/lifecycle/resume/agent-session-restart-offer'
import { restartActivityOnlyWaitsOnPerson } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-activity'

export type ResumeCandidate = AgentSessionRestartOffer

/** Keep refused/unconfirmed offers until manual continuation, successful retry, dismissal or chat closure. */
export type ResumeFailure = AgentSessionRestartFailure

type ResumeSelectionState = {
  checked: boolean | 'indeterminate'
  selectedCount: number
  total: number
}

export function resumeSelectionState(
  sessionIds: readonly string[],
  selected: ReadonlySet<string>
): ResumeSelectionState {
  const selectedCount = sessionIds.filter((sessionId) => selected.has(sessionId)).length
  const total = sessionIds.length
  const checked =
    total > 0 && selectedCount === total ? true : selectedCount > 0 ? 'indeterminate' : false
  return { checked, selectedCount, total }
}

export function toggleResumeSelection(
  sessionIds: readonly string[],
  state: ResumeSelectionState,
  onToggle: (sessionId: string, checked: boolean) => void
): void {
  const next = state.selectedCount < state.total
  for (const sessionId of sessionIds) {
    onToggle(sessionId, next)
  }
}

function allResumeSessionIds(candidates: readonly ResumeCandidate[]): string[] {
  return candidates.map((candidate) => candidate.sessionId)
}

/** Chats that were working; chats waiting on the person stay offered until they choose. */
export function launchResumeSessionIds(candidates: readonly ResumeCandidate[]): string[] {
  return allResumeSessionIds(
    candidates.filter((candidate) => !restartActivityOnlyWaitsOnPerson(candidate.activity))
  )
}
