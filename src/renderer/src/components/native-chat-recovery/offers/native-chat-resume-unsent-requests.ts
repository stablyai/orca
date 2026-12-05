import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'

// A lost reply is not a delivery receipt; retain uncertainty for as long as this occurrence lives.

export function createUnsentResumes() {
  const unsentResumes = new Map<string, number>()
  const UNSENT_RESUME_REASON = 'agent_session_restart_request_failed'

  type HostAnswer = { candidates: readonly ResumeCandidate[]; failed: readonly ResumeFailure[] }

  function markUnsentResumes(sessionIds: readonly string[], failedAt: number): void {
    sessionIds.forEach((sessionId) => unsentResumes.set(sessionId, failedAt))
  }

  /** A reply that could not confirm a chat continued marks it like a lost one, so it is not offered
   *  again once its run is replaced or closed. Returns whether it marked anything new. */
  function markSettledResumes(
    outcomes: readonly { sessionId: string; outcome: string }[],
    failedAt: number
  ): boolean {
    const unproven = outcomes.filter(
      ({ sessionId, outcome }) =>
        (outcome === 'unknown' || outcome === 'pending') && !unsentResumes.has(sessionId)
    )
    markUnsentResumes(
      unproven.map(({ sessionId }) => sessionId),
      failedAt
    )
    return unproven.length > 0
  }

  /** Retry, Dismiss and a launch's own resume each settle the chats they name afresh. */
  function forgetUnsentResumes(sessionIds: readonly string[] | undefined): void {
    if (sessionIds === undefined) {
      unsentResumes.clear()
      return
    }
    sessionIds.forEach((sessionId) => unsentResumes.delete(sessionId))
  }

  /**
   * Shows a chat this window may have resumed as one unconfirmed failure, whether the host lists it
   * as an offer, a failure or both. The mark ends only when a dismissal or the host's own launch
   * action settles the chat afresh, or the occurrence is replaced: even a host read made while this
   * window is idle can omit a chat the host still holds after a lost reply, then list it again once
   * that hold rolls back.
   */
  function withUnsentResumes<T extends HostAnswer>(answer: T): T {
    if (unsentResumes.size === 0) {
      return answer
    }
    // One row per marked chat, built from its failure when the host filed one, else its offer.
    const unsent = new Map<string, ResumeFailure>()
    for (const row of [...answer.candidates, ...answer.failed]) {
      const failedAt = unsentResumes.get(row.sessionId)
      if (failedAt !== undefined) {
        unsent.set(row.sessionId, {
          ...row,
          failedAt,
          outcome: 'unconfirmed',
          reason: UNSENT_RESUME_REASON,
          retryable: true
        })
      }
    }
    const unmarked = (row: { sessionId: string }) => !unsentResumes.has(row.sessionId)
    return {
      ...answer,
      candidates: answer.candidates.filter(unmarked),
      failed: [...answer.failed.filter(unmarked), ...unsent.values()]
    }
  }

  return { markUnsentResumes, markSettledResumes, forgetUnsentResumes, withUnsentResumes }
}

export const { markUnsentResumes, forgetUnsentResumes, withUnsentResumes } = createUnsentResumes()
