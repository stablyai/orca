export type DurableMutationPhase = 'mutate' | 'rollback'

/** Whether the profile still takes writes. Quit, maintenance, a freeze and a failed mutation each close it. */
export class ProfileWriteAdmission {
  private frozen = false
  private maintenance = false
  quitPending = false
  private quitFlush = false
  private failure: Error | null = null
  private phase: DurableMutationPhase | null = null
  private maintenanceWork: Promise<void> | null = null

  /** Nothing may be saved: the store is an import, or its storage was handed off. */
  get writesFrozen(): boolean {
    return this.frozen
  }

  get maintenancePending(): boolean {
    return this.maintenance
  }

  get quitFlushStarted(): boolean {
    return this.quitFlush
  }

  /** Quit or maintenance owns the last save; ordinary writers may not add another. */
  get isFinalizing(): boolean {
    return this.quitFlush || this.maintenance
  }

  get isClosed(): boolean {
    return this.frozen || this.isFinalizing
  }

  /** Set once a mutation threw and left partial edits in memory. */
  get fatalError(): Error | null {
    return this.failure
  }

  get mutationPhase(): DurableMutationPhase | null {
    return this.phase
  }

  /** Settles when maintenance has paused the profile, or failed to. */
  get pendingMaintenance(): Promise<void> | null {
    return this.maintenanceWork
  }

  freeze(): void {
    this.frozen = true
  }

  startQuitFlush(): void {
    this.quitFlush = true
  }

  startMaintenance(): void {
    this.maintenance = true
  }

  trackMaintenance(work: Promise<void>): void {
    this.maintenanceWork = work
  }

  /** Reopens the profile: maintenance left its storage unchanged. */
  endMaintenance(): void {
    this.frozen = false
    this.maintenance = false
    this.maintenanceWork = null
  }

  /** Closes the profile for good: partial edits must never be saved. */
  failMutation(error: unknown): void {
    this.frozen = true
    this.quitFlush = true
    this.failure = error instanceof Error ? error : new Error(String(error))
  }

  duringMutation<T>(phase: DurableMutationPhase, callback: () => T): T {
    this.phase = phase
    try {
      return callback()
    } finally {
      this.phase = null
    }
  }

  assertNoFatalError(): void {
    if (this.failure) {
      throw this.failure
    }
  }

  assertAcceptsMutations(): void {
    if (this.isClosed) {
      throw new Error('Cannot mutate finalized profile persistence')
    }
  }
}
