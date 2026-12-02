import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type {
  ProviderProcessCloseResult,
  ProviderProcessTree
} from '../../provider-process/provider-process-close'
import type { ProviderRelay } from './provider-relay'

export type RelayCloseGuard = (relay: ProviderRelay) => boolean

/** Tracks in-flight closes and unproven descendant-tree teardown so a relay stays retryable. */
export class ProviderRelayCloseState {
  private closingCount = 0
  private liveClosingCount = 0
  private treeUnproven = false

  get treeCloseUnproven(): boolean {
    return this.treeUnproven || this.closingCount > 0
  }

  get settled(): boolean {
    return !this.treeUnproven && this.closingCount === 0
  }

  canRemove(wasLive: boolean, { root, tree }: ProviderProcessCloseResult): boolean {
    return root === 'exited' && (tree === 'exited' || (!wasLive && !this.treeCloseUnproven))
  }

  async close(
    wasLive: boolean,
    managed: ManagedProviderProcess,
    tree: ProviderProcessTree | undefined,
    grace?: 'brief'
  ): Promise<ProviderProcessCloseResult> {
    this.closingCount += 1
    if (wasLive) {
      this.liveClosingCount += 1
    }
    try {
      const result = await managed.close(tree, grace === 'brief' ? { grace } : undefined)
      if (result.root === 'exited' && result.tree === 'exited') {
        this.treeUnproven = false
      } else if (wasLive || this.treeUnproven || this.liveClosingCount > 0) {
        this.treeUnproven = true
      }
      return result
    } finally {
      this.closingCount -= 1
      if (wasLive) {
        this.liveClosingCount -= 1
      }
    }
  }
}

export async function closeRelayForRemoval(
  relay: ProviderRelay,
  grace: unknown,
  guard?: RelayCloseGuard
): Promise<boolean> {
  if (guard && !guard(relay)) {
    return false
  }
  const wasLive = relay.live
  const result = await relay.close(grace === 'brief' ? 'brief' : undefined)
  const removable = () =>
    !relay.live && relay.closeState.canRemove(wasLive, result) && (guard?.(relay) ?? true)
  return removable() && (await relay.drainExitForClose(undefined, !!guard)) && removable()
}
