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
import type { ChatWorkerRelease, PtyList } from '../records/runtime-terminal-state-records'
import { tabListOfPty } from '../../session-tabs/person/person-workspace-target'

/** Host-scope sleep keys so same-id twins cannot wake or block one another's spawns. */
export function hostSleepKey(hostId: ExecutionHostId, worktreeId: string): HostScopedWorktreeKey {
  return composeWorktreeHostIdentity(hostId, worktreeIdentityKey(worktreeId))
}

/** `soleLivePtyId`: stop nothing unless it is the only live terminal; `stillWanted`: asked under the
 *  lock just before the stop starts. */
export type WorktreeTerminalSleepOptions = {
  soleLivePtyId?: string
  stillWanted?: () => boolean
  workerRelease?: ChatWorkerRelease
}

/** One host's copy of a worktree's tab list, as a sleep stops and records it. */
export type WorktreeSleepScope = {
  key: HostScopedWorktreeKey
  /** Which live PTYs are this copy's; a twin's PTYs are never stopped or filed under `key`. */
  fence: WorktreePtyHostFence
  /** Whose terminals: the host list's, or a teammate's own list's in a shared agent's Home. */
  list: PtyList
  /** The list's workspace, which its sleep state, events and resume records name: the workspace
   *  itself for the host list, the teammate's own workspace (`person:`) for theirs. */
  listWorkspaceId: string
}

/** The workspace a list's sleep is keyed, told and recorded by: the workspace itself for the host
 *  list, the teammate's own (`person:`) for theirs, so one list's sleep never wakes, blocks or
 *  replays as another's. */
export function listSleepWorkspaceId(worktreeId: string, list: PtyList = 'host'): string {
  return list === 'host' ? worktreeId : tabListOfPty({ holder: list, worktreeId })
}

/** Use the launch host resolver and refuse ambiguity. Capture once: repo retargeting while asleep must not move the slept host's record. */
export function resolveSleepScope(
  repos: readonly LaunchHostRepo[],
  worktree: { id: string; repoId: string; hostId?: string | null },
  list: PtyList = 'host'
): WorktreeSleepScope {
  const launch = resolveWorktreeLaunchHost(repos, worktree)
  if (launch.kind === 'ambiguous') {
    throw new Error('worktree_execution_host_unresolved')
  }
  const listWorkspaceId = listSleepWorkspaceId(worktree.id, list)
  return {
    key: hostSleepKey(getConnectionExecutionHostId(launch.connectionId), listWorkspaceId),
    fence: { resolvedConnectionId: launch.connectionId },
    list,
    listWorkspaceId
  }
}

/** Host-scoped sleep map with an O(1) worktree-id index for host-blind lookups. */
export class WorktreeSleepStateMap<V> {
  private readonly entriesByKey = new Map<HostScopedWorktreeKey, V>()
  private readonly keysByWorktreeId = new Map<string, Set<HostScopedWorktreeKey>>()

  get size(): number {
    return this.entriesByKey.size
  }

  has(key: HostScopedWorktreeKey): boolean {
    return this.entriesByKey.has(key)
  }

  get(key: HostScopedWorktreeKey): V | undefined {
    return this.entriesByKey.get(key)
  }

  set(key: HostScopedWorktreeKey, value: V): this {
    if (!this.entriesByKey.has(key)) {
      const worktreeId = getWorktreeIdFromHostIdentity(key)
      let keys = this.keysByWorktreeId.get(worktreeId)
      if (!keys) {
        keys = new Set()
        this.keysByWorktreeId.set(worktreeId, keys)
      }
      keys.add(key)
    }
    this.entriesByKey.set(key, value)
    return this
  }

  delete(key: HostScopedWorktreeKey): boolean {
    if (!this.entriesByKey.delete(key)) {
      return false
    }
    const worktreeId = getWorktreeIdFromHostIdentity(key)
    const keys = this.keysByWorktreeId.get(worktreeId)
    if (keys) {
      keys.delete(key)
      if (keys.size === 0) {
        this.keysByWorktreeId.delete(worktreeId)
      }
    }
    return true
  }

  clear(): void {
    this.entriesByKey.clear()
    this.keysByWorktreeId.clear()
  }

  keys(): MapIterator<HostScopedWorktreeKey> {
    return this.entriesByKey.keys()
  }

  values(): MapIterator<V> {
    return this.entriesByKey.values()
  }

  hasWorktree(
    worktreeId: string,
    holds?: (value: V, key: HostScopedWorktreeKey) => boolean
  ): boolean {
    const keys = this.keysByWorktreeId.get(worktreeIdentityKey(worktreeId))
    if (!keys) {
      return false
    }
    if (!holds) {
      return true
    }
    for (const key of keys) {
      const value = this.entriesByKey.get(key)
      if (value !== undefined && holds(value, key)) {
        return true
      }
    }
    return false
  }
}
