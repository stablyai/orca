import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  parseWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../shared/workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  ptyFiledIn,
  type RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import { worktreePtyBelongsToHost, type WorktreePtyHostFence } from './worktree-pty-host-fence'

export class LiveChildWorkerRemovalRefusalError extends Error {
  override readonly name = 'LiveChildWorkerRemovalRefusalError'
}

const normKey = (key: string): string => {
  const p = parseWorkspaceKey(key)
  return p?.type === 'worktree' ? `worktree:${worktreeIdentityKey(p.worktreeId)}` : key
}

const fenceFor = (hostId?: ExecutionHostId): WorktreePtyHostFence => {
  const host = parseExecutionHostId(hostId)
  if (!host) {
    return {}
  }
  return host.kind === 'runtime'
    ? { resolvedRuntimeEnvironmentId: host.environmentId }
    : { resolvedConnectionId: host.kind === 'ssh' ? host.targetId : null }
}

const metaFor = (store: RuntimeStore, id: string, hostId?: ExecutionHostId) =>
  hostId ? readWorktreeMetaForHost(store, id, hostId) : store.getWorktreeMeta(id)

const labelOf = (store: RuntimeStore, id: string, hostId?: ExecutionHostId): string => {
  const p = parseWorkspaceKey(id)
  if (p?.type === 'folder') {
    return store.getFolderWorkspaces?.().find((e) => e.id === p.folderWorkspaceId)?.name ?? id
  }
  return metaFor(store, id, hostId)?.displayName || getWorktreePathBasenameFromId(id) || id
}

export function assertNoLiveChildWorkerForRuntime(
  store: RuntimeStore | null,
  getDb: () => OrchestrationDb | null,
  probe: (handle: string) => RuntimePtyWorktreeRecord,
  targetIds: string | readonly string[],
  hostId?: ExecutionHostId
): void {
  let rows
  try {
    rows = store ? (getDb()?.listLegacyWorkerTerminalRecoveryRows() ?? []) : []
  } catch (error) {
    console.warn('Workspace removal could not read child worker activity', error)
    return
  }
  if (!store || rows.length === 0) {
    return
  }
  const ids = typeof targetIds === 'string' ? [targetIds] : targetIds
  const byKey = new Map(
    ids.map((id) => {
      const owner = hostId ?? parseExecutionHostId(store.getWorktreeMeta(id)?.hostId)?.id
      return [normKey(workspaceKeyOfRow(id)), { id, owner, fence: fenceFor(owner) }]
    })
  )
  for (const row of rows) {
    if (!row.worktree_id || !row.agent_terminal_handle) {
      continue
    }
    let pty: RuntimePtyWorktreeRecord
    try {
      pty = probe(row.agent_terminal_handle)
    } catch {
      continue
    }
    if (!pty.connected || !ptyFiledIn(pty.worktreeId, row.worktree_id, 'every')) {
      continue
    }
    const lineage =
      store.getWorkspaceLineage?.(workspaceKeyOfRow(row.worktree_id)) ??
      (pty.worktreeId !== row.worktree_id
        ? store.getWorkspaceLineage?.(workspaceKeyOfRow(pty.worktreeId))
        : undefined)
    const target = lineage ? byKey.get(normKey(lineage.parentWorkspaceKey)) : undefined
    if (
      !lineage ||
      !target ||
      !worktreePtyBelongsToHost(pty.ptyId, pty.connectionId, target.fence)
    ) {
      continue
    }
    const parent = parseWorkspaceKey(lineage.parentWorkspaceKey)
    const targetInst =
      parent?.type === 'worktree'
        ? metaFor(store, parent.worktreeId, target.owner)?.instanceId
        : undefined
    if (lineage.parentInstanceId && targetInst && lineage.parentInstanceId !== targetInst) {
      continue
    }
    throw new LiveChildWorkerRemovalRefusalError(
      `Cannot remove ${labelOf(store, target.id, target.owner)}: child workspace ${labelOf(store, row.worktree_id, hostId)} has a running worker (task ${row.task_id}). Stop the worker or wait for it to finish, then retry.`
    )
  }
}
