/** Continue and dismiss actions, begun and settled. Resumes of different chats may overlap, as the
 *  host's per-chat admission allows; a dismissal runs alone, and the host's launch action waits for
 *  the occurrence to go idle instead of dropping. */
export function createRestartActionTurn() {
  let begun = 0
  let settled = 0
  let dismissal = false
  /** Set when an action begins while another is in flight; cleared by a host read made while idle. */
  let overlapped = false
  let finish = (): void => {}
  let done: Promise<void> = Promise.resolve()
  return {
    begun: () => begun,
    settled: () => settled,
    idle: () => begun === settled,
    dismissing: () => dismissal,
    /** Overlapping actions answer with host snapshots taken at different moments, so none of them
     *  is current until a host read made once the occurrence is idle again. */
    overlapped: () => overlapped,
    reconciled(): void {
      overlapped = false
    },
    /** Starts an action and returns its number. */
    begin(dismissing = false): number {
      if (begun === settled) {
        done = new Promise((resolve) => {
          finish = resolve
        })
      } else {
        overlapped = true
      }
      dismissal = dismissing
      begun += 1
      return begun
    },
    /** Settles one action; a disposed occurrence no longer counts it. Waiters wake once idle. */
    end(counted: boolean): void {
      if (counted) {
        settled += 1
      }
      if (begun === settled) {
        dismissal = false
      }
      if (!counted || begun === settled) {
        finish()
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

/** What a person's Resume or Retry got: taken, refused (a dismissal is running, or every named chat
 *  is already resuming), or nothing left to send (no selection, or the occurrence is gone). */
export type RestartContinueAdmission = 'accepted' | 'busy' | 'gone'

/** A person's Resume or Retry from outside the toast. Their continue begins its action before its
 *  first await, so the action count says at once whether the occurrence took it. A refusal is
 *  reported, never queued or re-sent. */
export function startRestartContinue(
  occurrence: Readonly<{
    actionsBegun: () => number
    continueNativeChatRestartOffer: (sessionIds: readonly string[]) => Promise<unknown>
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
