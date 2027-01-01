import type { BoundTerminal } from '../attachment/bound-terminal'
import type { RemoteRuntimePtyRecoveryState } from './remote-runtime-pty-recovery-state'

type Retry = (recoveryEpoch: number) => void

/** The host lists the pane's terminal but has no process for it. The pane then stops asking until something changes. */
export class NoProcessPark {
  // Why counted: one "no PTY" answer can be a host mount race; a second in a row is a terminal to wait for.
  private refusal: { handle: string; count: number } | null = null
  // The published surface a parked pane already tried; only different evidence is worth another check.
  private parked: {
    handle: string
    incarnationId: string | null
    sawPending: boolean
    retry: Retry
  } | null = null

  constructor(
    private readonly bound: Pick<BoundTerminal, 'handle' | 'incarnationId'>,
    private readonly recovery: Pick<
      RemoteRuntimePtyRecoveryState,
      'currentEpoch' | 'hasPendingRetry' | 'parkRetryForExternalTrigger'
    >
  ) {}

  // Why derived: any failure that replaces the parked retry ends the park without its own bookkeeping.
  get isActive(): boolean {
    return (
      this.parked?.handle === this.bound.handle && this.recovery.hasPendingRetry(this.parked.retry)
    )
  }

  /** How many times in a row the host refused this handle, this time included. */
  countRefusal(handle: string): number {
    const count = this.refusal?.handle === handle ? this.refusal.count + 1 : 1
    this.refusal = { handle, count }
    return count
  }

  /** Parks with no timer; false when the recovery takes no parked retry now. */
  park(handle: string, retry: Retry): boolean {
    // Why before parking: the park announces itself, and that state must already name its reason.
    this.parked = {
      handle,
      incarnationId: this.bound.incarnationId,
      sawPending: false,
      retry
    }
    if (!this.recovery.parkRetryForExternalTrigger(this.recovery.currentEpoch, retry)) {
      this.parked = null
      return false
    }
    return true
  }

  /** The host published the pane without a terminal, so the next one it names is new. */
  noteSurfacePending(): void {
    if (this.parked) {
      this.parked.sawPending = true
    }
  }

  // Why: snapshots republish on every sibling title or status change; only a re-minted surface
  // or a new process behind the handle is worth a check.
  isWorthACheck(incarnationId: string | null | undefined): boolean {
    return (
      this.parked !== null &&
      (this.parked.sawPending ||
        (incarnationId != null && incarnationId !== this.parked.incarnationId))
    )
  }

  reset(): void {
    this.refusal = null
    this.parked = null
  }
}
