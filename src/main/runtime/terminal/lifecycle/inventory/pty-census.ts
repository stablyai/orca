import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { ResolvedWorktree } from '../../../workspaces/catalog/runtime-worktree-path-identity'
import type { PtyInventoryListing } from '../pty-controller-listings'
import type { PtyInventoryRefreshOptions } from '../runtime-pty-controller-contract'

export type PtyInventoryRequest = {
  resolvedWorktrees: ResolvedWorktree[]
  /** One workspace whose terminals are asked about; null for all of them. */
  targetWorktreeId: string | null
  deadline: number | undefined
  /** One host asked: null for this machine; undefined asks every host. */
  connectionId: string | null | undefined
  isStaleRetry: boolean
  options: PtyInventoryRefreshOptions | undefined
}

/** What one listing proves: which hosts answered it, and which terminals live there. */
export class PtyCensus {
  readonly queriedHostIds: Set<ExecutionHostId>
  readonly allLivePtyIds: Set<string>
  private readonly livePtyIdsInTarget = new Set<string>()

  constructor(
    listing: PtyInventoryListing,
    readonly request: PtyInventoryRequest,
    /** The newest liveness observation when the listing was asked for: anything later outranks it. */
    readonly observationWhenAsked: number
  ) {
    this.queriedHostIds = new Set(listing.hostIds)
    this.allLivePtyIds = new Set(listing.processes.map((session) => session.id))
    if (request.connectionId === undefined) {
      this.addSshHostsOf(this.allLivePtyIds)
    }
  }

  get livePtyIds(): Set<string> {
    return this.request.targetWorktreeId ? this.livePtyIdsInTarget : this.allLivePtyIds
  }

  /** A targeted refresh of a Home takes the terminals filed under its teammates' workspaces too. */
  isInTarget(worktreeId: string | null): boolean {
    const { targetWorktreeId } = this.request
    return (
      !targetWorktreeId ||
      (!!worktreeId && worktreeIdsEqual(physicalWorkspaceOf(worktreeId), targetWorktreeId))
    )
  }

  addLiveInTarget(ptyId: string): void {
    this.livePtyIdsInTarget.add(ptyId)
  }

  private addSshHostsOf(ptyIds: Iterable<string>): void {
    for (const ptyId of ptyIds) {
      const hostId = getPtyExecutionHost(ptyId)
      if (hostId && hostId !== 'foreign' && parseExecutionHostId(hostId)?.kind === 'ssh') {
        this.queriedHostIds.add(hostId)
      }
    }
  }
}
