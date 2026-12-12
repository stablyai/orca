import {
  resumeOfferWitness,
  type ResumeCandidate,
  type ResumeFailure
} from '../tree/native-chat-resume-on-restart-grouping'

// A lost reply is not a delivery receipt; retain uncertainty for as long as this occurrence lives.

export function createUnsentResumes() {
  /** `witness`: the cut the request was sent for; without one the mark holds whatever the host lists. */
  const unsentResumes = new Map<string, { failedAt: number; witness: string | undefined }>()
  const UNSENT_RESUME_REASON = 'agent_session_restart_request_failed'

  type HostAnswer = { candidates: readonly ResumeCandidate[]; failed: readonly ResumeFailure[] }

  /** `sent`: the rows the request went out with. */
  function markUnsentResumes(
    sessionIds: readonly string[],
    failedAt: number,
    sent: readonly ResumeCandidate[]
  ): void {
    const witnesses = new Map(sent.map((row) => [row.sessionId, resumeOfferWitness(row)]))
    sessionIds.forEach((sessionId) =>
      unsentResumes.set(sessionId, { failedAt, witness: witnesses.get(sessionId) })
    )
  }

  /** A reply that could not confirm a chat continued marks it like a lost one, so it is not offered
   *  again once its run is replaced or closed. Returns whether it marked anything new. */
  function markSettledResumes(
    outcomes: readonly { sessionId: string; outcome: string }[],
    failedAt: number,
    sent: readonly ResumeCandidate[]
  ): boolean {
    const unproven = outcomes.filter(
      ({ sessionId, outcome }) =>
        (outcome === 'unknown' || outcome === 'pending') && !unsentResumes.has(sessionId)
    )
    markUnsentResumes(
      unproven.map(({ sessionId }) => sessionId),
      failedAt,
      sent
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
   * that hold rolls back. A host row for a later cut of the chat is not that request's to hold: the
   * chat's rows then show as the host lists them.
   */
  function withUnsentResumes<T extends HostAnswer>(answer: T): T {
    if (unsentResumes.size === 0) {
      return answer
    }
    const rows = [...answer.candidates, ...answer.failed]
    const laterCut = new Set(
      rows
        .filter((row) => {
          const witness = unsentResumes.get(row.sessionId)?.witness
          return witness !== undefined && witness !== resumeOfferWitness(row)
        })
        .map((row) => row.sessionId)
    )
    // One row per marked chat, built from its failure when the host filed one, else its offer.
    const unsent = new Map<string, ResumeFailure>()
    for (const row of rows) {
      const mark = unsentResumes.get(row.sessionId)
      if (mark && !laterCut.has(row.sessionId)) {
        unsent.set(row.sessionId, {
          ...row,
          failedAt: mark.failedAt,
          outcome: 'unconfirmed',
          reason: UNSENT_RESUME_REASON,
          retryable: true
        })
      }
    }
    const unmarked = (row: { sessionId: string }) => !unsent.has(row.sessionId)
    return {
      ...answer,
      candidates: answer.candidates.filter(unmarked),
      failed: [...answer.failed.filter(unmarked), ...unsent.values()]
    }
  }

  return { markUnsentResumes, markSettledResumes, forgetUnsentResumes, withUnsentResumes }
}

export const { markUnsentResumes, forgetUnsentResumes, withUnsentResumes } = createUnsentResumes()
