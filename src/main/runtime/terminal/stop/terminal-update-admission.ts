/** Close per-runtime spawn admission between update census and server stop; time-bound it so vanished desktops cannot lock users out. */
export const TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE =
  'This server is restarting for an update. Try again in a moment.'

export class TerminalUpdateAdmissionClosedError extends Error {
  constructor() {
    super(TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE)
    this.name = 'TerminalUpdateAdmissionClosedError'
  }
}

export type WorktreeTerminalSpawnLeaseOptions = {
  refuseSleptWorktree?: boolean
  reattachSessionId?: string
  requireAttachOnly?: () => void
}

/** Live sessions the daemon vouches for; null when it could not answer. */
type ListLiveSessionIds = () => Promise<readonly string[] | null>

// Lazy: the daemon modules' xterm polyfill defines a global `window` on import.
async function listLiveDaemonSessionIds(): Promise<string[] | null> {
  const { listLiveDaemonPtyIds } =
    await import('../../../daemon/providers/lifecycle/daemon-provider-state')
  return listLiveDaemonPtyIds()
}

export class TerminalUpdateAdmission {
  private closedUntilMs = 0
  private fenceId: string | undefined
  private heldUntilExit = false
  private closeLeases = 0
  private inventoryInFlight: Promise<ReadonlySet<string> | null> | null = null
  private inventoryQueued: Promise<ReadonlySet<string> | null> | null = null
  private spawnsInFlight = 0
  private settledWaiters: (() => void)[] = []

  constructor(
    private readonly listLiveSessionIds: ListLiveSessionIds = listLiveDaemonSessionIds,
    private readonly now: () => number = Date.now
  ) {}

  /** Closes admission for `durationMs` (0 reopens); returns when it reopens on its own. */
  close(durationMs: number, fenceId?: string): number {
    // A legacy close or release cannot replace a live fence owned by another operation.
    if (this.fenceId && this.isClosed() && this.fenceId !== fenceId) {
      return 0
    }
    if (fenceId && (durationMs === 0 ? fenceId !== this.fenceId : this.isClosed())) {
      return 0
    }
    this.fenceId = durationMs > 0 ? fenceId : undefined
    this.closedUntilMs = durationMs > 0 ? this.now() + durationMs : 0
    return this.closedUntilMs
  }

  ownsFence(id: string, deadline: number): boolean {
    return this.fenceId === id && this.closedUntilMs === deadline && deadline > this.now()
  }

  isClosed(): boolean {
    if (this.heldUntilExit || this.closeLeases > 0 || this.closedUntilMs > this.now()) {
      return true
    }
    // Once admission reopens, a clock adjustment cannot make its old census valid again.
    this.fenceId = undefined
    return false
  }

  /**
   * Closes admission until the returned release runs. Independent of the timed gate, so a census
   * reopening or expiring its own close cannot reopen an install that is still deciding.
   */
  acquireCloseLease(): () => void {
    this.closeLeases += 1
    let released = false
    return () => {
      if (!released) {
        released = true
        this.closeLeases -= 1
      }
    }
  }

  /** The server has begun to stop: nothing it starts now can outlive it, whatever a census asks. */
  holdUntilExit(): void {
    this.heldUntilExit = true
  }

  /** While closed, admit only daemon-proven live reattachments with attachOnly, so an exited session cannot spawn after the census. */
  async admit(
    reattachSessionId: string | undefined
  ): Promise<{ release: () => void; attachOnly: boolean }> {
    // Counted before any await, so a census closing admission meanwhile waits for this spawn.
    this.spawnsInFlight += 1
    let released = false
    const release = (): void => {
      if (released) {
        return
      }
      released = true
      this.spawnsInFlight -= 1
      if (this.spawnsInFlight === 0) {
        const waiters = this.settledWaiters
        this.settledWaiters = []
        for (const resolve of waiters) {
          resolve()
        }
      }
    }
    if (!this.isClosed()) {
      return { release, attachOnly: false }
    }
    // An unanswered daemon never vouches a session alive, so that reattach is refused too.
    let vouched: boolean | undefined
    if (reattachSessionId && this.closeLeases > 0) {
      const shared = await this.liveSessionIdsAskedFromNow()
      if (!this.isClosed()) {
        // The install let go while this waited: nothing is closed for it to be measured against.
        return { release, attachOnly: false }
      }
      vouched = shared?.has(reattachSessionId)
    } else if (reattachSessionId) {
      vouched = (await this.listLiveSessionIds().catch(() => null))?.includes(reattachSessionId)
    }
    if (!vouched) {
      release()
      throw new TerminalUpdateAdmissionClosedError()
    }
    return { release, attachOnly: true }
  }

  /**
   * Under an install's lease: one inventory in flight, and every reattachment arriving meanwhile
   * shares the next one. Each caller's answer is asked after it arrived, so a session that exited
   * before the reattachment is never vouched for by an older answer. The answer is a set, so the
   * callers sharing it do not each walk it.
   */
  private liveSessionIdsAskedFromNow(): Promise<ReadonlySet<string> | null> {
    const ask = (): Promise<ReadonlySet<string> | null> => {
      const asked = (async () => this.listLiveSessionIds())().then(
        (ids) => ids && new Set(ids),
        () => null
      )
      this.inventoryInFlight = asked
      void asked.then(() => {
        if (this.inventoryInFlight === asked) {
          this.inventoryInFlight = null
        }
      })
      return asked
    }
    if (!this.inventoryInFlight) {
      return ask()
    }
    this.inventoryQueued ??= this.inventoryInFlight.then(() => {
      this.inventoryQueued = null
      // A lease released meanwhile leaves nobody to answer: no further inventory starts for it.
      return this.closeLeases > 0 ? ask() : null
    })
    return this.inventoryQueued
  }

  /**
   * Holds `acquire`'s lease in flight too, so a census waits for it as for the spawn it guards.
   * `requireAttachOnly` runs when the spawn was admitted only as an attach.
   */
  async hold(
    reattachSessionId: string | undefined,
    acquire: () => Promise<() => void>,
    requireAttachOnly: (() => void) | undefined
  ): Promise<() => void> {
    const { release: releaseAdmission, attachOnly } = await this.admit(reattachSessionId)
    try {
      if (attachOnly) {
        requireAttachOnly?.()
      }
      const releaseLease = await acquire()
      return () => {
        releaseLease()
        releaseAdmission()
      }
    } catch (error) {
      releaseAdmission()
      throw error
    }
  }

  /** Whether every spawn admitted before the close finished within `timeoutMs`. */
  waitForSpawnsToSettle(timeoutMs: number): Promise<boolean> {
    if (this.spawnsInFlight === 0) {
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      const settle = (): void => {
        clearTimeout(timer)
        resolve(true)
      }
      const timer = setTimeout(() => {
        this.settledWaiters = this.settledWaiters.filter((waiter) => waiter !== settle)
        resolve(false)
      }, timeoutMs)
      this.settledWaiters.push(settle)
    })
  }
}
