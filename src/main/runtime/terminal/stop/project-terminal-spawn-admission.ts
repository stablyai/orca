import {
  CheckoutIdentityChangedError,
  verifyCheckoutIdentity,
  type ExpectedCheckoutIdentity
} from '../../orchestration/workers/checkout-identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorktreeTerminalLeases } from './worktree-terminal-leases'
import {
  TerminalUpdateAdmission,
  type WorktreeTerminalSpawnLeaseOptions
} from './terminal-update-admission'
import {
  type ExecutionHostId,
  getConnectionExecutionHostId,
  getRepoSshConnectionId
} from '#shared/execution-host/execution-host'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'

/** Admits a terminal spawn: not during an update's last census, and not into a project removed from its host. */
export class ProjectTerminalSpawnAdmission {
  /** Closed by an update's last census until the stop; every spawn lease passes it. */
  readonly updates = new TerminalUpdateAdmission()

  constructor(
    private readonly getStore: () => RuntimeStore | null,
    private readonly leases: WorktreeTerminalLeases
  ) {}

  /** Later spawns into the project on that host are refused while no row there registers it. */
  markRemoved(repoId: string, hostId: ExecutionHostId): void {
    const removedHosts = this.removedProjectHosts.get(repoId) ?? new Set<ExecutionHostId>()
    removedHosts.add(hostId)
    this.removedProjectHosts.set(repoId, removedHosts)
  }

  /** Removed projects' spawn hosts by id; ids are UUIDs, so a remaining row means a same-id sibling. */
  private readonly removedProjectHosts = new Map<string, Set<ExecutionHostId>>()

  /**
   * `target` is the spawn's own workspace copy: the host whose provider runs it. An update's closed
   * admission still lets through an attach to `reattachSessionId`, calling `requireAttachOnly` so
   * the caller spawns attach-only.
   */
  async acquire(
    target: HostWorktreeTarget | undefined,
    opts: WorktreeTerminalSpawnLeaseOptions = {}
  ): Promise<() => void> {
    // Admission first: the whole lease, lock wait included, is a spawn an update's census awaits.
    return await this.updates.hold(
      opts.reattachSessionId,
      () => this.acquireInProject(target, opts),
      opts.requireAttachOnly
    )
  }

  private async acquireInProject(
    target: HostWorktreeTarget | undefined,
    opts: WorktreeTerminalSpawnLeaseOptions
  ): Promise<() => void> {
    const release = await this.leases.acquireSpawn(target, opts)
    const repoId = target ? getRepoIdFromWorktreeId(target.id) : null
    const removedHosts = repoId ? this.removedProjectHosts.get(repoId) : undefined
    // Recheck removal under the lease after queued spawns; another host's same-id repo cannot admit this host's spawn.
    if (
      target &&
      repoId &&
      removedHosts &&
      !this.removedProjectAdmitsSpawn(repoId, removedHosts, target.hostId)
    ) {
      release()
      throw new Error('repo_not_found')
    }
    if (opts.expectedCheckout) {
      try {
        await assertExpectedCheckoutUnderLease(this.getStore(), target, opts)
      } catch (error) {
        release()
        throw error
      }
    }
    return release
  }

  /** Only a surviving row on the spawn's own host, or any row when no removal touched it. */
  private removedProjectAdmitsSpawn(
    repoId: string,
    removedHosts: ReadonlySet<ExecutionHostId>,
    spawnHostId: ExecutionHostId
  ): boolean {
    // Why every row: a `runtime:` stamp can name files registered here (repo-execution-host.ts).
    const survivors = (this.getStore()?.getRepos() ?? []).filter((row) => row.id === repoId)
    if (!removedHosts.has(spawnHostId)) {
      return survivors.length > 0
    }
    return survivors.some(
      (row) => getConnectionExecutionHostId(getRepoSshConnectionId(row)) === spawnHostId
    )
  }
}

export function assertExpectedCheckoutMeta(
  store: Pick<RuntimeStore, 'peekWorktreeMetaForHost'> | null | undefined,
  target: HostWorktreeTarget | undefined,
  expectedCheckout: ExpectedCheckoutIdentity,
  fallbackWorkspace?: { instanceId?: string | null; createdAt?: number } | null
): void {
  if (!target) {
    throw new CheckoutIdentityChangedError()
  }
  const meta = store?.peekWorktreeMetaForHost?.(target.id, target.hostId)
  const workspace = expectedCheckout.recordedInstanceId
    ? meta
      ? { instanceId: meta.instanceId }
      : null
    : fallbackWorkspace
      ? {
          ...fallbackWorkspace,
          ...(meta?.instanceId !== undefined ? { instanceId: meta.instanceId } : {})
        }
      : null
  if (
    verifyCheckoutIdentity({
      recordedInstanceId: expectedCheckout.recordedInstanceId,
      recordedCreatedAt: expectedCheckout.recordedCreatedAt,
      workspace
    }) !== 'exact'
  ) {
    throw new CheckoutIdentityChangedError()
  }
}

async function assertExpectedCheckoutUnderLease(
  store: RuntimeStore | null,
  target: HostWorktreeTarget | undefined,
  opts: WorktreeTerminalSpawnLeaseOptions
): Promise<void> {
  const expected = opts.expectedCheckout!
  if (expected.recordedInstanceId) {
    assertExpectedCheckoutMeta(store, target, expected)
    opts.onExpectedCheckoutConfirmed?.(expected.recordedInstanceId)
    return
  }
  const workspace = target
    ? await opts.resolveExpectedCheckoutWorkspace?.().catch(() => null)
    : null
  const workspaceInstanceId = workspace?.instanceId ?? undefined
  const metaInstanceId = target
    ? store?.peekWorktreeMetaForHost?.(target.id, target.hostId)?.instanceId
    : undefined
  // Reject fallback/stale snapshots lacking instanceId or disagreeing with current host metadata.
  if (!workspaceInstanceId || !metaInstanceId || metaInstanceId !== workspaceInstanceId) {
    throw new CheckoutIdentityChangedError()
  }
  assertExpectedCheckoutMeta(store, target, expected, workspace ?? null)
  opts.onExpectedCheckoutConfirmed?.(workspaceInstanceId)
}
