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
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { resolveKeyedFolderWorkspaceFromStore } from '../../workspaces/catalog/workspace-selector-candidates'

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
    return this.leases.acquireSpawn(target, {
      ...opts,
      beforeWake: async () => {
        const repoId = target ? getRepoIdFromWorktreeId(target.id) : null
        const removedHosts = repoId ? this.removedProjectHosts.get(repoId) : undefined
        // Recheck removal and checkout identity under the lease before clearing sleep state.
        if (
          target &&
          repoId &&
          removedHosts &&
          !this.removedProjectAdmitsSpawn(repoId, removedHosts, target.hostId)
        ) {
          throw new Error('repo_not_found')
        }
        if (opts.expectedCheckout) {
          await assertExpectedCheckoutUnderLease(this.getStore(), target, opts)
        }
      }
    })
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

type CheckoutMetaStore =
  | (Pick<RuntimeStore, 'peekWorktreeMetaForHost'> &
      Partial<Pick<RuntimeStore, 'getFolderWorkspaces' | 'getProjectGroups' | 'getRepos'>>)
  | null
  | undefined

function readCheckoutMeta(
  store: CheckoutMetaStore,
  target: HostWorktreeTarget
): { instanceId?: string; createdAt?: number } | undefined {
  if (parseWorkspaceKey(target.id)?.type === 'folder') {
    if (!store?.getRepos) {
      return undefined
    }
    try {
      const folder = resolveKeyedFolderWorkspaceFromStore(
        {
          getFolderWorkspaces: store.getFolderWorkspaces,
          getProjectGroups: store.getProjectGroups,
          getRepos: store.getRepos
        },
        target.id,
        target.hostId
      )
      return folder ? { instanceId: folder.id, createdAt: folder.createdAt } : undefined
    } catch {
      return undefined
    }
  }
  const meta = store?.peekWorktreeMetaForHost?.(target.id, target.hostId)
  return meta ? { instanceId: meta.instanceId } : undefined
}

export function assertExpectedCheckoutMeta(
  store: CheckoutMetaStore,
  target: HostWorktreeTarget | undefined,
  expectedCheckout: ExpectedCheckoutIdentity,
  fallbackWorkspace?: { instanceId?: string | null; createdAt?: number } | null
): void {
  if (!target) {
    throw new CheckoutIdentityChangedError()
  }
  const meta = readCheckoutMeta(store, target)
  const workspace = expectedCheckout.recordedInstanceId
    ? meta
      ? { instanceId: meta.instanceId }
      : null
    : fallbackWorkspace
      ? {
          ...fallbackWorkspace,
          ...(meta?.createdAt !== undefined ? { createdAt: meta.createdAt } : {}),
          ...(meta?.instanceId !== undefined ? { instanceId: meta.instanceId } : {})
        }
      : (meta ?? null)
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
  if (target && parseWorkspaceKey(target.id)?.type === 'folder') {
    const meta = readCheckoutMeta(store, target)
    if (!meta?.instanceId) {
      throw new CheckoutIdentityChangedError()
    }
    assertExpectedCheckoutMeta(store, target, expected, meta)
    opts.onExpectedCheckoutConfirmed?.(meta.instanceId)
    return
  }
  const workspace = target
    ? await opts.resolveExpectedCheckoutWorkspace?.().catch(() => null)
    : null
  const meta = target ? readCheckoutMeta(store, target) : undefined
  const workspaceInstanceId = workspace?.instanceId ?? undefined
  const metaInstanceId = meta?.instanceId
  // Reject fallback/stale snapshots lacking instanceId or disagreeing with current host metadata.
  if (!workspaceInstanceId || !metaInstanceId || metaInstanceId !== workspaceInstanceId) {
    throw new CheckoutIdentityChangedError()
  }
  assertExpectedCheckoutMeta(store, target, expected, workspace ?? null)
  opts.onExpectedCheckoutConfirmed?.(workspaceInstanceId)
}
