import type { ExpectedCheckoutIdentity } from '../../orchestration/workers/checkout-identity'
import type { PtyList } from '../records/runtime-terminal-state-records'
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
  expectedCheckout?: ExpectedCheckoutIdentity
  /** Authoritative workspace lookup for legacy createdAt-only checkout checks under the spawn lease. */
  resolveExpectedCheckoutWorkspace?: () => Promise<{
    instanceId?: string | null
    createdAt?: number
  } | null>
  /** Called once the spawn lease confirms the checkout's durable instanceId for pre-spawn recheck. */
  onExpectedCheckoutConfirmed?: (instanceId: string) => void
  /** Whose list the spawn opens in: it wakes, or is refused by, that list's sleep alone. */
  list?: PtyList
  reattachSessionId?: string
  requireAttachOnly?: () => void
}

const SPAWN_SETTLE_MS = 10_000

/** Live sessions the daemon vouches for among `sessionIds`; null when it could not answer. */
type ListLiveSessionIds = (sessionIds: readonly string[]) => Promise<readonly string[] | null>

// Lazy: the daemon modules' xterm polyfill defines a global `window` on import.
async function listLiveDaemonSessionIds(sessionIds: readonly string[]): Promise<string[] | null> {
  const { listLiveDaemonPtyIds } =
    await import('../../../daemon/providers/lifecycle/daemon-provider-state')
  return listLiveDaemonPtyIds(sessionIds)
}

/** Whether the daemon vouches that `sessionId` is live; silent or absent sessions are refused. */
export async function isDaemonSessionProvenLive(
  sessionId: string | undefined,
  listLiveSessionIds: ListLiveSessionIds = listLiveDaemonSessionIds
): Promise<boolean> {
  const live = sessionId ? await listLiveSessionIds([sessionId]).catch(() => null) : null
  return Boolean(sessionId && live?.includes(sessionId))
}

export class TerminalUpdateAdmission {
  private closedUntilMs = 0
  private fenceId: string | undefined
  private pauseChatSends = false
  private checkBeforeStop: (() => boolean) | undefined
  private heldUntilExit = false
  private closeLeases = 0
  private spawnsInFlight = 0
  private settledWaiters: (() => void)[] = []

  constructor(
    private readonly listLiveSessionIds: ListLiveSessionIds = listLiveDaemonSessionIds,
    private readonly now: () => number = Date.now
  ) {}

  /** Closes admission for `durationMs` (0 reopens); returns when it reopens on its own. */
  close(durationMs: number, fenceId?: string, pauseChatSends = false): number {
    // A legacy close or release cannot replace a live fence owned by another operation.
    if (this.fenceId && this.isClosed() && this.fenceId !== fenceId) {
      return 0
    }
    if (fenceId && (durationMs === 0 ? fenceId !== this.fenceId : this.isClosed())) {
      return 0
    }
    this.fenceId = durationMs > 0 ? fenceId : undefined
    this.pauseChatSends = durationMs > 0 && (!!fenceId || pauseChatSends)
    this.checkBeforeStop = undefined
    this.closedUntilMs = durationMs > 0 ? this.now() + durationMs : 0
    return this.closedUntilMs
  }

  ownsFence(id: string, deadline: number): boolean {
    if (this.fenceId !== id || this.closedUntilMs !== deadline || deadline <= this.now()) {
      return false
    }
    try {
      return this.checkBeforeStop?.() ?? true
    } catch {
      return false
    }
  }

  isClosed(): boolean {
    if (this.heldUntilExit || this.closeLeases > 0 || this.closedUntilMs > this.now()) {
      return true
    }
    // Once admission reopens, a clock adjustment cannot make its old census valid again.
    this.fenceId = undefined
    this.pauseChatSends = false
    this.checkBeforeStop = undefined
    return false
  }

  /** A terminal-only count fences provider starts but need not stop work on an attached agent. */
  pausesAttachedChatSends(): boolean {
    return this.heldUntilExit || this.closeLeases > 0 || (this.pauseChatSends && this.isClosed())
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
    // Under an install's lease a request can only attach or be refused: the install does not wait for it.
    const counted = this.closeLeases === 0
    if (counted) {
      this.spawnsInFlight += 1
    }
    let released = false
    const release = (): void => {
      if (released || !counted) {
        return
      }
      released = true
      this.spawnsInFlight -= 1
      if (this.spawnsInFlight === 0) {
        for (const resolve of this.settledWaiters.splice(0)) {
          resolve()
        }
      }
    }
    if (!this.isClosed()) {
      return { release, attachOnly: false }
    }
    // An unanswered daemon never vouches a session alive, so that reattach is refused too.
    if (!(await isDaemonSessionProvenLive(reattachSessionId, this.listLiveSessionIds))) {
      release()
      throw new TerminalUpdateAdmissionClosedError()
    }
    return { release, attachOnly: true }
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

  /** Closes admission, waits for pre-close spawns to settle, then runs `count`. */
  async closeAndCount<T>(
    mode:
      | { durationMs: number; fenceId?: string; pauseChatSends?: boolean }
      | { lease: true; signal?: AbortSignal },
    count: (
      stillFenced: () => boolean,
      recheckBeforeStop: (check: () => boolean) => void
    ) => Promise<T>
  ) {
    const signal = 'lease' in mode ? mode.signal : undefined
    signal?.throwIfAborted()
    const closedUntil =
      'lease' in mode ? 0 : this.close(mode.durationMs, mode.fenceId, mode.pauseChatSends)
    const lostFence = () =>
      'durationMs' in mode &&
      mode.durationMs > 0 &&
      (closedUntil <= this.now() ||
        this.closedUntilMs !== closedUntil ||
        this.fenceId !== mode.fenceId)
    if (lostFence()) {
      return { settled: false as const, closedUntil }
    }
    const release = 'lease' in mode ? this.acquireCloseLease() : () => {}
    try {
      if (
        ('lease' in mode || closedUntil > 0) &&
        !(await this.waitForSpawnsToSettle(SPAWN_SETTLE_MS, signal))
      ) {
        release()
        return { settled: false as const, closedUntil }
      }
      signal?.throwIfAborted()
      if (lostFence()) {
        return { settled: false as const, closedUntil }
      }
      let guard: (() => boolean) | undefined
      const value = await count(
        () => 'lease' in mode || (mode.durationMs > 0 && !lostFence()),
        (check) => {
          guard = check
        }
      )
      if (lostFence()) {
        return { settled: false as const, closedUntil }
      }
      if ('fenceId' in mode && mode.fenceId && mode.durationMs > 0) {
        this.checkBeforeStop = guard
      }
      return { settled: true as const, value, closedUntil, release }
    } catch (error) {
      release()
      throw error
    }
  }

  /** Whether every spawn admitted before the close finished within `timeoutMs`. */
  waitForSpawnsToSettle(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason)
    }
    if (this.spawnsInFlight === 0) {
      return Promise.resolve(true)
    }
    return new Promise((resolve, reject) => {
      const done = (finish: () => void): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.settledWaiters = this.settledWaiters.filter((waiter) => waiter !== settle)
        finish()
      }
      const settle = (): void => done(() => resolve(true))
      const onAbort = (): void => done(() => reject(signal?.reason))
      const timer = setTimeout(() => done(() => resolve(false)), timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.settledWaiters.push(settle)
    })
  }
}
