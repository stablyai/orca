/** Continue and dismiss actions, begun and settled. One owns the occurrence at a time; the host's
 *  launch action waits its turn instead of dropping. */
export function createRestartActionTurn() {
  let begun = 0
  let settled = 0
  let finish = (): void => {}
  let done: Promise<void> = Promise.resolve()
  return {
    begun: () => begun,
    settled: () => settled,
    idle: () => begun === settled,
    /** Starts an action and returns its number. */
    begin(): number {
      begun += 1
      done = new Promise((resolve) => {
        finish = resolve
      })
      return begun
    },
    /** Settles the current action; a disposed occurrence no longer counts it. */
    end(counted: boolean): void {
      finish()
      if (counted) {
        settled += 1
      }
    },
    /** Wakes waiters without settling, so a disposed occurrence lets them return. */
    wake(): void {
      finish()
    },
    async waitIdle(gone: () => boolean): Promise<void> {
      while (!gone() && begun !== settled) {
        await done
      }
    }
  }
}

/** What a person's Resume or Retry got: taken, refused because another action is running on that
 *  computer, or nothing left to send (no selection, or the occurrence is gone). */
export type RestartContinueAdmission = 'accepted' | 'busy' | 'gone'

/** A person's Resume or Retry from outside the toast. Their continue takes the turn before its
 *  first await, so the turn count says at once whether the occurrence took it; it refuses while
 *  another action holds the turn (a dismissal with no running row, or a resume) or a run is in
 *  flight. A refusal is reported, never queued or re-sent. */
export function startRestartContinue(
  occurrence: Readonly<{
    actionsBegun: () => number
    continueNativeChatRestartOffer: (sessionIds: readonly string[]) => Promise<void>
  }>,
  sessionIds: readonly string[]
): RestartContinueAdmission {
  if (sessionIds.length === 0) {
    return 'gone'
  }
  const before = occurrence.actionsBegun()
  void occurrence.continueNativeChatRestartOffer(sessionIds)
  return occurrence.actionsBegun() !== before ? 'accepted' : 'busy'
}
