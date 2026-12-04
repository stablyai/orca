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
  private treeUnproven: boolean

  constructor(private readonly requireTreeProof = false) {
    this.treeUnproven = requireTreeProof
  }

  get treeCloseUnproven(): boolean {
    return this.treeUnproven || this.closingCount > 0
  }

  get settled(): boolean {
    return !this.treeUnproven && this.closingCount === 0
  }

  canRemove(wasLive: boolean, { root, tree, selfExit }: ProviderProcessCloseResult): boolean {
    return (
      root === 'exited' &&
      (tree === 'exited' ||
        (!this.requireTreeProof && (selfExit === true || (!wasLive && !this.treeCloseUnproven))))
    )
  }

  private treeExited({ root, tree, selfExit }: ProviderProcessCloseResult): boolean {
    return root === 'exited' && (tree === 'exited' || (!this.requireTreeProof && selfExit === true))
  }

  proveTreeExited(result: ProviderProcessCloseResult): boolean {
    const proven = this.treeExited(result)
    this.treeUnproven ||= !proven
    return proven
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
      if (this.treeExited(result)) {
        this.treeUnproven = false
      } else if (
        this.requireTreeProof ||
        wasLive ||
        this.treeUnproven ||
        this.liveClosingCount > 0
      ) {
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
