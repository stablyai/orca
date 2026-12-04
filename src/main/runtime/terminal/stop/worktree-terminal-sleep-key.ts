import {
  getConnectionExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import {
  composeWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../shared/worktree/host-qualified-identity'
import {
  resolveWorktreeLaunchHost,
  type LaunchHostRepo
} from '../../workspaces/catalog/worktree-launch-host-repo'
import type { WorktreePtyHostFence } from '../../workspaces/removal/worktree-pty-host-fence'

/** Host-scope sleep keys so same-id twins cannot wake or block one another's spawns. */
export function hostSleepKey(hostId: ExecutionHostId, worktreeId: string): HostScopedWorktreeKey {
  return composeWorktreeHostIdentity(hostId, worktreeIdentityKey(worktreeId))
}

/** One host's copy of a worktree, as a sleep stops and records it. */
export type WorktreeSleepScope = {
  key: HostScopedWorktreeKey
  /** Which live PTYs are this copy's; a twin's PTYs are never stopped or filed under `key`. */
  fence: WorktreePtyHostFence
}

/** Use the launch host resolver and refuse ambiguity. Capture once: repo retargeting while asleep must not move the slept host's record. */
export function resolveSleepScope(
  repos: readonly LaunchHostRepo[],
  worktree: { id: string; repoId: string; hostId?: string | null }
): WorktreeSleepScope {
  const launch = resolveWorktreeLaunchHost(repos, worktree)
  if (launch.kind === 'ambiguous') {
    throw new Error('worktree_execution_host_unresolved')
  }
  return {
    key: hostSleepKey(getConnectionExecutionHostId(launch.connectionId), worktree.id),
    fence: { resolvedConnectionId: launch.connectionId }
  }
}

/** Keep host-scoped records and the host-blind membership used by bare workspace readers. */
export class WorktreeTerminalSleepStates<State> extends Map<HostScopedWorktreeKey, State> {
  private readonly workspaceCounts = new Map<string, number>()

  constructor() {
    super()
  }

  hasWorkspace(worktreeId: string): boolean {
    return this.workspaceCounts.has(worktreeIdentityKey(worktreeId))
  }

  override set(key: HostScopedWorktreeKey, state: State): this {
    if (!this.has(key)) {
      const id = getWorktreeIdFromHostIdentity(key)
      this.workspaceCounts.set(id, (this.workspaceCounts.get(id) ?? 0) + 1)
    }
    return super.set(key, state)
  }

  override delete(key: HostScopedWorktreeKey): boolean {
    if (!super.delete(key)) {
      return false
    }
    const id = getWorktreeIdFromHostIdentity(key)
    const count = this.workspaceCounts.get(id)!
    if (count === 1) {
      this.workspaceCounts.delete(id)
    } else {
      this.workspaceCounts.set(id, count - 1)
    }
    return true
  }

  override clear(): void {
    super.clear()
    this.workspaceCounts.clear()
  }
}
