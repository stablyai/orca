import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  parseWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  getWorktreePathBasenameFromId,
  rewriteWorktreeIdPath
} from '../../../../shared/worktree/id'
import { canonicalWorktreePath } from '../../../git/worktrees/catalog/worktree-path-comparison'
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
  return p?.type === 'worktree'
    ? `worktree:${rewriteWorktreeIdPath(p.worktreeId, canonicalWorktreePath)}`
    : key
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
  ptys: Iterable<RuntimePtyWorktreeRecord>,
  getDb: () => OrchestrationDb | null,
  probe: (handle: string) => RuntimePtyWorktreeRecord | undefined,
  targetIds: string | readonly string[],
  hostId?: ExecutionHostId
): void {
  if (!store) {
    return
  }
  const byKey = new Map(
    (typeof targetIds === 'string' ? [targetIds] : targetIds).map((id) => {
      const isFolder = parseWorkspaceKey(id)?.type === 'folder'
      const owner = isFolder
        ? undefined
        : (hostId ?? parseExecutionHostId(store.getWorktreeMeta(id)?.hostId)?.id)
      // Folder UUIDs are unique across hosts and explicitly allow cross-host child checkouts.
      return [normKey(workspaceKeyOfRow(id)), { id, isFolder, owner, fence: fenceFor(owner) }]
    })
  )
  const lineageOf = (id: string) => {
    const direct = store.getWorkspaceLineage?.(workspaceKeyOfRow(id))
    const legacy = direct ? undefined : store.getWorktreeLineage?.(id)
    return (
      direct ??
      (legacy && {
        parentWorkspaceKey: workspaceKeyOfRow(legacy.parentWorktreeId),
        parentInstanceId: legacy.parentWorktreeInstanceId,
        childInstanceId: legacy.worktreeInstanceId
      })
    )
  }
  // Filter connected PTYs in memory first so childless/unrelated removals never open or query SQLite.
  const candidates = new Map<
    string,
    {
      target: { id: string; owner?: ExecutionHostId }
      childId: string
      childOwner?: ExecutionHostId
    }
  >()
  for (const pty of ptys) {
    if (!pty.connected) {
      continue
    }
    const childId = physicalWorkspaceOf(pty.worktreeId)
    const lineage = lineageOf(childId)
    const target = lineage ? byKey.get(normKey(lineage.parentWorkspaceKey)) : undefined
    if (
      !lineage ||
      !target ||
      !worktreePtyBelongsToHost(pty.ptyId, pty.connectionId, target.fence)
    ) {
      continue
    }
    const parent = parseWorkspaceKey(lineage.parentWorkspaceKey)
    const targetInst = target.isFolder
      ? undefined
      : (metaFor(store, target.id, target.owner)?.instanceId ??
        (parent?.type === 'worktree'
          ? metaFor(store, parent.worktreeId, target.owner)?.instanceId
          : undefined))
    const childOwner = pty.connectionId
      ? toSshExecutionHostId(pty.connectionId)
      : pty.ptyId.startsWith('remote:')
        ? undefined
        : LOCAL_EXECUTION_HOST_ID
    const childInst = metaFor(store, childId, childOwner)?.instanceId
    if (
      (lineage.parentInstanceId && targetInst && lineage.parentInstanceId !== targetInst) ||
      (lineage.childInstanceId && childInst && lineage.childInstanceId !== childInst)
    ) {
      continue
    }
    candidates.set(pty.ptyId, { target, childId, childOwner })
  }
  if (candidates.size === 0) {
    return
  }
  let rows
  try {
    rows = getDb()?.listLegacyWorkerTerminalRecoveryRows() ?? []
  } catch (error) {
    console.warn('Workspace removal could not read child worker activity', error)
    return
  }
  for (const row of rows) {
    if (!row.worktree_id || !row.agent_terminal_handle) {
      continue
    }
    let pty: RuntimePtyWorktreeRecord | undefined
    try {
      pty = probe(row.agent_terminal_handle)
    } catch {
      continue
    }
    const hit = pty ? candidates.get(pty.ptyId) : undefined
    if (
      !hit ||
      !pty ||
      !ptyFiledIn(pty.worktreeId, row.worktree_id, 'every') ||
      (row.process_incarnation &&
        pty.incarnationId &&
        row.process_incarnation !== pty.incarnationId)
    ) {
      continue
    }
    throw new LiveChildWorkerRemovalRefusalError(
      `Cannot remove ${labelOf(store, hit.target.id, hit.target.owner)}: child workspace ${labelOf(store, hit.childId, hit.childOwner)} has a running worker (task ${row.task_id}). Stop the worker or wait for it to finish, then retry.`
    )
  }
}
