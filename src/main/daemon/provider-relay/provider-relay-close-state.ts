import { providerGroupAbsent } from '../../provider-process/provider-group-orphan-guard'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { ProviderRelay } from './provider-relay'
import type {
  ProviderProcessCloseResult,
  ProviderProcessTree
} from '../../provider-process/provider-process-close'

/** Read-only group probe for an exited supervised POSIX child whose initial group reap timed out. */
function supervisedPosixGroupAbsent(managed: ManagedProviderProcess): boolean {
  if (process.platform === 'win32' || !managed.supervised) {
    return false
  }
  const pgid = managed.child.writerPid
  return (
    typeof pgid === 'number' && Number.isSafeInteger(pgid) && pgid >= 2 && providerGroupAbsent(pgid)
  )
}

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
  /**
   * The agent exited before its descendants could be captured, so no retry can prove its tree;
   * its owner proved the process group it led gone (on Windows, ended the job that held its tree),
   * which is the most this daemon can ever show.
   */
  private groupClosed = false
  /** The last close found no descendant snapshot after root exit; only owned group/job absence remains. */
  private treeUnobservable = false
  private closeWaiters: (() => void)[] | null = null

  /** Windows: ends what the stopped agent left in its job; true once the job that held its tree is ended. */
  endOwnedTree: () => boolean = () => false

  get closing(): boolean {
    return this.closingCount > 0
  }

  get treeCloseUnproven(): boolean {
    return this.treeUnproven || this.closingCount > 0
  }

  /** For a listing. Retryable: a retried close can still prove the tree, or one is running. */
  get listed() {
    const retryable = this.closingCount > 0 || (this.treeUnproven && !this.treeUnobservable)
    return {
      ...(this.treeCloseUnproven ? { treeCloseUnproven: true as const } : {}),
      ...(retryable ? { treeCloseRetryable: true as const } : {})
    }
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

  canRemove(wasLive: boolean, result: ProviderProcessCloseResult): boolean {
    return (
      result.root === 'exited' && (this.treeProven(result) || (!wasLive && !this.treeCloseUnproven))
    )
  }

  proveTreeExited(result: ProviderProcessCloseResult): boolean {
    const proven = this.treeProven(result)
    this.treeUnproven ||= !proven
    return proven
  }

  private treeProven({ root, tree, selfExit }: ProviderProcessCloseResult): boolean {
    return root === 'exited' && (tree === 'exited' || selfExit === true || this.groupClosed)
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
      // Signal-0 on -pgid returns ESRCH only when no member of the owned group lives; PID reuse fails closed.
      this.treeUnobservable = tree?.treeUnobservable === true
      this.groupClosed ||=
        result.root === 'exited' &&
        this.treeUnobservable &&
        (managed.child.groupVerdict === 'exited' ||
          supervisedPosixGroupAbsent(managed) ||
          this.endOwnedTree())
      if (this.treeProven(result)) {
        this.treeUnproven = false
      } else if (wasLive || this.treeUnproven || this.liveClosingCount > 0) {
        this.treeUnproven = true
      }
      return result
    } catch (error) {
      if (wasLive || this.treeUnproven || this.liveClosingCount > 0) {
        this.treeUnproven = true
      }
      throw error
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

type RelayCloseRemovalOutcome = {
  closed: boolean
  result: ProviderProcessCloseResult | null
}

export async function closeRelayForRemoval(
  relay: ProviderRelay,
  grace: unknown,
  finishedOnly: boolean
): Promise<RelayCloseRemovalOutcome> {
  if (finishedOnly && !relay.reclaimable) {
    return { closed: false, result: null }
  }
  const wasLive = relay.live
  const result = await relay.close(grace === 'brief' ? 'brief' : undefined)
  if (finishedOnly && !relay.closeState.proveTreeExited(result)) {
    return { closed: false, result }
  }
  const removable = (): boolean =>
    finishedOnly ? relay.reclaimable : !relay.live && relay.closeState.canRemove(wasLive, result)
  const closed = removable() && (await relay.drainExitForClose()) && removable()
  return { closed, result }
}

function logProviderRelayClose(entry: {
  relay: ProviderRelay
  info: { pid: number | null; agent: string | null }
  startedAt: number
  finishedOnly: boolean
  closed: boolean
  result: ProviderProcessCloseResult | null
  log: (event: string, details?: Record<string, unknown>) => void
}): void {
  const { relay, info, startedAt, finishedOnly, closed, result, log } = entry
  log(closed ? 'relay-closed' : 'relay-close-unproven', {
    relayId: relay.relayId,
    pid: info.pid,
    agent: info.agent,
    finishedOnly,
    elapsedMs: Math.max(0, Date.now() - startedAt),
    root: result?.root ?? null,
    tree: result?.tree ?? null,
    ...(closed ? {} : { treeCloseUnproven: relay.closeState.treeCloseUnproven })
  })
}

export async function closeAndLogProviderRelay(
  relay: ProviderRelay,
  grace: unknown,
  finishedOnly: boolean,
  log: (event: string, details?: Record<string, unknown>) => void
): Promise<boolean> {
  const startedAt = Date.now()
  const info = relay.info()
  const { closed, result } = await closeRelayForRemoval(relay, grace, finishedOnly)
  if (finishedOnly && result === null) {
    return false
  }
  logProviderRelayClose({ relay, info, startedAt, finishedOnly, closed, result, log })
  return closed
}

/** Post-expiry close proof: skips exit drain and spool overrun since retention already ended. */
export async function closeExpiredProviderRelay(
  relay: ProviderRelay,
  log: (event: string, details?: Record<string, unknown>) => void
): Promise<boolean> {
  const startedAt = Date.now()
  const info = relay.info()
  const result = await relay.close('brief')
  const closed = !relay.live && relay.closeState.settled
  logProviderRelayClose({ relay, info, startedAt, finishedOnly: false, closed, result, log })
  return closed
}
