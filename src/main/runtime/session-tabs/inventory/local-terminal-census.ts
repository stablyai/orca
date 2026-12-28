import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { SessionTabsInventoryPublication } from './session-tabs-inventory-publication'

// Bounds how stale a reused census may be: a terminal the controller holds but the runtime was never told about
// shows up within this long, while a burst of reads still shares one census.
const LOCAL_TERMINAL_CENSUS_REUSE_MS = 1_000

export type LocalTerminalCensusHost = {
  hasPtyController(): boolean
  getPtyControllerGeneration(): number
  listResolvedWorktrees(): Promise<ResolvedWorktree[]>
  refreshLocalPtyRecords(worktrees: ResolvedWorktree[]): Promise<PtyControllerInventory | null>
}

export class LocalTerminalCensus {
  private latest: { receipt: () => boolean; takenAt: number } | null = null
  private pending: Promise<(() => boolean) | null> | null = null

  constructor(
    private readonly publication: Pick<SessionTabsInventoryPublication, 'getAuthoritativeEpoch'>,
    private readonly host: LocalTerminalCensusHost
  ) {}

  /** A census of this machine's terminals, the only ones callers ask after. Reads within a second share its receipt,
   *  which stays current only while the same controller and published graph own the census. */
  refresh(): Promise<(() => boolean) | null> {
    const census = this.latest
    if (
      census &&
      performance.now() - census.takenAt < LOCAL_TERMINAL_CENSUS_REUSE_MS &&
      census.receipt()
    ) {
      return Promise.resolve(census.receipt)
    }
    this.pending ??= this.take().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  private async take(): Promise<(() => boolean) | null> {
    const epoch = this.publication.getAuthoritativeEpoch()
    if (epoch === null || !this.host.hasPtyController()) {
      return null
    }
    const generation = this.host.getPtyControllerGeneration()
    const takenAt = performance.now()
    const inventory = await this.host.refreshLocalPtyRecords(
      await this.host.listResolvedWorktrees()
    )
    if (!inventory) {
      return null
    }
    const receipt = () =>
      this.host.getPtyControllerGeneration() === generation &&
      this.publication.getAuthoritativeEpoch() === epoch
    this.latest = { receipt, takenAt }
    return receipt
  }
}
