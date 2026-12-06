import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { ProviderRelay } from './provider-relay'
import type {
  ProviderProcessCloseResult,
  ProviderProcessTree
} from '../../provider-process/provider-process-close'

export function countProviderRelayStates(relays: ReadonlyMap<string, ProviderRelay>) {
  let [runningRelays, outstandingRelays] = [0, 0]
  for (const relay of relays.values()) {
    runningRelays += Number(relay.live)
    outstandingRelays += Number(!relay.reclaimable)
  }
  return { liveRelays: relays.size, runningRelays, outstandingRelays }
}

/** Tracks in-flight closes and unproven descendant-tree teardown so a relay stays retryable. */
export class ProviderRelayCloseState {
  private closingCount = 0
  private liveClosingCount = 0
  private treeUnproven = false
  private closeWaiters: (() => void)[] | null = null

  get closing(): boolean {
    return this.closingCount > 0
  }

  get treeCloseUnproven(): boolean {
    return this.treeUnproven || this.closingCount > 0
  }

  get settled(): boolean {
    return !this.treeUnproven && this.closingCount === 0
  }

  waitForClose(): Promise<void> {
    if (this.closingCount === 0) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      ;(this.closeWaiters ??= []).push(resolve)
    })
  }

  canRemove(wasLive: boolean, { root, tree, selfExit }: ProviderProcessCloseResult): boolean {
    return (
      root === 'exited' &&
      (tree === 'exited' || selfExit === true || (!wasLive && !this.treeCloseUnproven))
    )
  }

  proveTreeExited({ root, tree, selfExit }: ProviderProcessCloseResult): boolean {
    const proven = root === 'exited' && (tree === 'exited' || selfExit === true)
    this.treeUnproven ||= !proven
    return proven
  }

  /**
   * A reaper re-check after the root's exit proved the descendants are gone: the close settles
   * and the relay may leave the listing again.
   */
  settleReprovedTree(): boolean {
    this.treeUnproven = false
    return this.settled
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
      if (result.root === 'exited' && (result.tree === 'exited' || result.selfExit === true)) {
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
      if (this.closingCount === 0 && this.closeWaiters) {
        const waiters = this.closeWaiters
        this.closeWaiters = null
        for (const resolve of waiters) {
          resolve()
        }
      }
    }
  }
}

export async function closeRelayForRemoval(
  relay: ProviderRelay,
  grace: unknown,
  finishedOnly: boolean
): Promise<boolean> {
  if (finishedOnly && !relay.reclaimable) {
    return false
  }
  const wasLive = relay.live
  const result = await relay.close(grace === 'brief' ? 'brief' : undefined)
  if (finishedOnly && !relay.closeState.proveTreeExited(result)) {
    return false
  }
  const removable = (): boolean =>
    finishedOnly ? relay.reclaimable : !relay.live && relay.closeState.canRemove(wasLive, result)
  return removable() && (await relay.drainExitForClose()) && removable()
}
