export type HostHandleReplacementPolicy = 'reuse' | 'prefer-replacement' | 'require-replacement'

const STRICTNESS: Record<HostHandleReplacementPolicy, number> = {
  reuse: 0,
  'prefer-replacement': 1,
  'require-replacement': 2
}

export function stricterReplacementPolicy(
  left: HostHandleReplacementPolicy,
  right: HostHandleReplacementPolicy
): HostHandleReplacementPolicy {
  return STRICTNESS[left] >= STRICTNESS[right] ? left : right
}

/** How strongly this recovery needs another handle than the one it lost; only ever stricter, per handle. */
export class HostHandleReplacement {
  private handle: string | null = null
  private policy: HostHandleReplacementPolicy = 'reuse'

  strengthen(handle: string, requested: HostHandleReplacementPolicy): void {
    if (this.handle !== handle) {
      this.handle = handle
      this.policy = requested
      return
    }
    this.policy = stricterReplacementPolicy(this.policy, requested)
  }

  /** The stricter of what the caller requests and what this recovery already learned about the handle. */
  effective(
    handle: string,
    requested: HostHandleReplacementPolicy = 'reuse'
  ): HostHandleReplacementPolicy {
    return this.handle === handle ? stricterReplacementPolicy(requested, this.policy) : requested
  }

  reset(): void {
    this.handle = null
    this.policy = 'reuse'
  }
}
