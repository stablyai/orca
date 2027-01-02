import type { UpdateStatus } from '#shared/updater/update-status-types'

export type UpdateNudgeStore = {
  getPendingUpdateNudgeId?: () => string | null
  getDismissedUpdateNudgeId?: () => string | null
  setPendingUpdateNudgeId?: (id: string | null) => void
  setDismissedUpdateNudgeId?: (id: string | null) => void
}

/** The nudge campaign attached to the current check, and when it counts as shown or dismissed. */
export class UpdateNudgeCampaign {
  private store: UpdateNudgeStore = {}
  private activeId: string | null = null
  private awaitingOutcome = false

  get isAwaitingOutcome(): boolean {
    return this.awaitingOutcome
  }

  connectStore(store: UpdateNudgeStore): void {
    this.store = store
  }

  getPendingId(): string | null {
    return this.store.getPendingUpdateNudgeId?.() ?? null
  }

  getDismissedId(): string | null {
    return this.store.getDismissedUpdateNudgeId?.() ?? null
  }

  start(id: string): void {
    this.awaitingOutcome = true
    this.store.setPendingUpdateNudgeId?.(id)
  }

  setActive(id: string | null): void {
    this.activeId = id
  }

  deferUntilRetry(): void {
    this.activeId = null
    this.awaitingOutcome = false
  }

  dismiss(expectedId?: string): void {
    const pendingId = this.getPendingId()
    // A late close of an older offer must not use up a newer campaign the user has not seen.
    if (expectedId && expectedId !== (pendingId ?? this.activeId)) {
      return
    }
    const id = expectedId ?? this.activeId ?? pendingId
    if (id) {
      this.store.setDismissedUpdateNudgeId?.(id)
      this.clearPending()
    }
  }

  /** `publishingWindow`: the check ran against a last-good release while the newest was still publishing. */
  settleOutcome(state: UpdateStatus['state'], publishingWindow: boolean): void {
    if (
      !this.awaitingOutcome ||
      state === 'checking' ||
      state === 'downloading' ||
      state === 'downloaded'
    ) {
      return
    }
    if (publishingWindow) {
      // A temporary last-good result must not consume the newest-release campaign.
      this.deferUntilRetry()
      return
    }
    if (state === 'available') {
      this.awaitingOutcome = false
      return
    }
    // A no-update result consumes the campaign so up-to-date users are not nudged every poll.
    if (this.activeId) {
      this.store.setDismissedUpdateNudgeId?.(this.activeId)
    }
    this.clearPending()
  }

  /** Attach campaign IDs only to actionable/error states whose dismissal acknowledges them. */
  decorate(status: UpdateStatus): UpdateStatus {
    if (
      !this.activeId ||
      status.state === 'idle' ||
      status.state === 'checking' ||
      status.state === 'not-available'
    ) {
      return status
    }
    return { ...status, activeNudgeId: this.activeId }
  }

  private clearPending(): void {
    this.deferUntilRetry()
    this.store.setPendingUpdateNudgeId?.(null)
  }
}
