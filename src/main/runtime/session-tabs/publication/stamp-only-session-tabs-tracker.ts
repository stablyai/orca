import type { MobileSessionTabSubscription } from '../../construction/runtime-identity-state'

/**
 * Tracks workspaces whose coalesced session-tabs frame carries only a completion stamp.
 * A stamp-only update never overtakes an in-flight full chat delivery without keeping chat listeners included.
 */
export class StampOnlySessionTabsTracker {
  private readonly stampOnlyWorktrees = new Set<string>()
  private readonly inFlightChatDeliveryCount = new Map<string, number>()

  clear(worktreeId: string): void {
    this.stampOnlyWorktrees.delete(worktreeId)
  }

  isMarked(worktreeId: string): boolean {
    return this.stampOnlyWorktrees.has(worktreeId)
  }

  markIfUncontested(worktreeId: string, hasFullPendingChange: boolean): void {
    if (!hasFullPendingChange && !this.inFlightChatDeliveryCount.has(worktreeId)) {
      this.stampOnlyWorktrees.add(worktreeId)
    }
  }

  consume(worktreeId: string): boolean {
    return (
      this.stampOnlyWorktrees.delete(worktreeId) && !this.inFlightChatDeliveryCount.has(worktreeId)
    )
  }

  wrapDelivery<
    Args extends [
      result: { worktree: string },
      changeSequence: number,
      clientNavigationId?: string,
      candidates?: readonly MobileSessionTabSubscription[],
      ...unknown[]
    ]
  >(deliver: (...args: Args) => Promise<boolean>): (...args: Args) => Promise<boolean> {
    return (...args) => this.trackDelivery(args[0].worktree, args[2], args[3], deliver(...args))
  }

  trackDelivery(
    worktreeId: string,
    navigation: string | undefined,
    candidates: readonly MobileSessionTabSubscription[] | undefined,
    delivery: Promise<boolean>
  ): Promise<boolean> {
    const includesChatListeners =
      navigation === undefined &&
      (candidates === undefined ||
        candidates.some((subscription) => subscription.scope === 'agent-sessions'))
    if (!includesChatListeners) {
      return delivery
    }
    this.inFlightChatDeliveryCount.set(
      worktreeId,
      (this.inFlightChatDeliveryCount.get(worktreeId) ?? 0) + 1
    )
    return delivery.finally(() => {
      const remaining = (this.inFlightChatDeliveryCount.get(worktreeId) ?? 1) - 1
      if (remaining <= 0) {
        this.inFlightChatDeliveryCount.delete(worktreeId)
      } else {
        this.inFlightChatDeliveryCount.set(worktreeId, remaining)
      }
    })
  }
}
