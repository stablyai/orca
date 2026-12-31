import {
  stricterReplacementPolicy,
  type HostHandleReplacementPolicy
} from './host-handle-replacement'

/** A recovery resubscribes once at a time. The last ask that comes meanwhile is remembered, for the caller to look at when that attempt ends. */
export class ResubscribeTurn {
  private epoch: number | null = null
  private askedHandle: string | null = null
  private askedPolicy: HostHandleReplacementPolicy = 'reuse'

  /** False when no attempt of this recovery is running, so the caller starts one. */
  joinRunning(
    recoveryEpoch: number,
    handle: string,
    replacementPolicy: HostHandleReplacementPolicy
  ): boolean {
    if (this.epoch !== recoveryEpoch) {
      return false
    }
    // Why: concurrent stale errors belong to their own handle; don't carry an old handle's replacement requirement onto its successor.
    if (this.askedHandle !== handle) {
      this.askedHandle = handle
      this.askedPolicy = replacementPolicy
    } else {
      this.askedPolicy = stricterReplacementPolicy(this.askedPolicy, replacementPolicy)
    }
    return true
  }

  begin(recoveryEpoch: number): void {
    this.epoch = recoveryEpoch
    this.askedHandle = null
    this.askedPolicy = 'reuse'
  }

  /** What was asked for during the attempt, if anything. A newer attempt keeps its own. */
  finish(
    recoveryEpoch: number
  ): { handle: string; replacementPolicy: HostHandleReplacementPolicy } | null {
    if (this.epoch !== recoveryEpoch) {
      return null
    }
    const handle = this.askedHandle
    const replacementPolicy = this.askedPolicy
    this.epoch = null
    this.askedHandle = null
    this.askedPolicy = 'reuse'
    return handle ? { handle, replacementPolicy } : null
  }
}
