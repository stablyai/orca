import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { claimItemIdentity } from '../../../shared/window-ownership/window-claims'
import {
  reconcileNewProjectWorkspacesSync,
  runMembershipReconcile
} from './window-ownership-lifecycle'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

export type MembershipReconcileRunner = {
  readonly getPorts: () => WindowOwnershipPorts
  readonly getQuiesceTimeoutMs: () => number
  readonly enqueueMutation: (task: () => Promise<void>) => Promise<void>
}

/** Bound project pop-out's initial-row wait (P9) and never reject a claim on scan errors; the membership watch reconciles when rows land. */
export async function waitForInitialRowsBounded(
  ports: WindowOwnershipPorts,
  timeoutMs: number
): Promise<void> {
  const wait = ports.catalog.waitForInitialRows?.()
  if (!wait) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    wait.catch((error: unknown) =>
      console.warn('[window-ownership] initial row wait failed; claiming with cached rows:', error)
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  })
}

/** Coordinates coalesced async reconciliation and synchronous creation placement (F8/R3/N6/Decision 5). */
export class WindowMembershipReconciler {
  private queued = false
  private dirtyVersion = 0
  private lastReconciledVersion = 0

  constructor(
    private readonly state: WindowOwnershipState,
    private readonly runner: MembershipReconcileRunner
  ) {}

  /** Synchronously flush pending new-project workspace placement when dirty (F8/R3). Returns true if async reconcile is still needed. */
  reconcileNewProjectWorkspacesIfDirty(): boolean {
    if (
      this.dirtyVersion === this.lastReconciledVersion ||
      this.state.claimsByWindow.size === 0 ||
      !this.state.hasProjectClaims()
    ) {
      return false
    }
    const version = this.dirtyVersion
    const hasRemaining = reconcileNewProjectWorkspacesSync(this.state, this.runner.getPorts())
    if (!hasRemaining) {
      this.lastReconciledVersion = version
    }
    return hasRemaining
  }

  /** Place a newly created or re-created worktree into its owning window immediately (N6, Owner Decision 5). */
  async reconcileCreatedWorktree(
    hostId: ExecutionHostId,
    workspaceKey: string,
    instanceId?: string
  ): Promise<void> {
    if (this.state.claimsByWindow.size === 0) {
      return
    }
    this.dirtyVersion += 1
    const existingClaimWindow = this.state.claimByItem.get(
      claimItemIdentity({ kind: 'workspace', hostId, workspaceKey })
    )
    let contradictsWorkspaceClaim = false
    if (existingClaimWindow && !this.state.closingWindows.has(existingClaimWindow) && instanceId) {
      const existingClaims = this.state.claimsByWindow.get(existingClaimWindow) ?? []
      contradictsWorkspaceClaim = existingClaims.some(
        (claim) =>
          claim.kind === 'workspace' &&
          claim.hostId === hostId &&
          claim.workspaceKey === workspaceKey &&
          claim.instanceId !== undefined &&
          claim.instanceId !== instanceId
      )
    }
    if (contradictsWorkspaceClaim) {
      await this.reconcileNow()
      return
    }
    if (this.state.hasProjectClaims() && this.reconcileNewProjectWorkspacesIfDirty()) {
      await this.reconcileNow()
    }
  }

  schedule(): void {
    if (this.state.claimsByWindow.size === 0) {
      return
    }
    // Coalesce O(rows) lineage/membership planning to once per task (R3).
    this.dirtyVersion += 1
    if (this.queued) {
      return
    }
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      if (this.lastReconciledVersion !== this.dirtyVersion) {
        void this.reconcileNow()
      }
    })
  }

  async reconcileNow(): Promise<void> {
    if (this.state.claimsByWindow.size === 0) {
      return
    }
    await this.runner.enqueueMutation(async () => {
      const version = this.dirtyVersion
      await runMembershipReconcile({
        state: this.state,
        ports: this.runner.getPorts(),
        quiesceTimeoutMs: this.runner.getQuiesceTimeoutMs()
      })
      this.lastReconciledVersion = version
    })
  }
}
