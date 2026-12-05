import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  parseWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  getWorktreePathBasenameFromId,
  rewriteWorktreeIdPath,
  splitWorktreeId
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

type ActiveHandleWorkerRow = {
  task_id: string
  process_incarnation: string | null
  worktree_id: string | null
  agent_terminal_handle: string | null
}

const ACTIVE_WORKERS_BY_HANDLES_SQL = `SELECT dc.task_id, dc.process_incarnation, wd.worktree_id, wd.agent_terminal_handle
FROM worker_dispatches wd
JOIN dispatch_contexts dc ON dc.id = wd.dispatch_id
WHERE wd.agent_terminal_handle IS NOT NULL
  AND wd.agent_terminal_handle IN (SELECT value FROM json_each(?))
  AND wd.state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')`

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
  getHandles: (ptyId: string) => readonly string[],
  getDb: () => OrchestrationDb | null,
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
  const matchChild = (childId: string, pty: RuntimePtyWorktreeRecord) => {
    const lineage = lineageOf(childId)
    const target = lineage ? byKey.get(normKey(lineage.parentWorkspaceKey)) : undefined
    if (
      !lineage ||
      !target ||
      !worktreePtyBelongsToHost(pty.ptyId, pty.connectionId, target.fence)
    ) {
      return null
    }
    const parent = parseWorkspaceKey(lineage.parentWorkspaceKey)
    const targetInst = target.isFolder
      ? undefined
      : (metaFor(store, target.id, target.owner)?.instanceId ??
        (parent?.type === 'worktree'
          ? metaFor(store, parent.worktreeId, target.owner)?.instanceId
          : undefined))
    const childOwner: ExecutionHostId | undefined = pty.connectionId
      ? toSshExecutionHostId(pty.connectionId)
      : pty.ptyId.startsWith('remote:')
        ? undefined
        : LOCAL_EXECUTION_HOST_ID
    const childInst = metaFor(store, childId, childOwner)?.instanceId
    if (
      (lineage.parentInstanceId && targetInst && lineage.parentInstanceId !== targetInst) ||
      (lineage.childInstanceId && childInst && lineage.childInstanceId !== childInst)
    ) {
      return null
    }
    return { target, childId, childOwner }
  }
  // Collect minted handles of candidate connected PTYs in memory first (zero DB open/scan for unrelated work).
  const byHandle = new Map<
    string,
    { pty: RuntimePtyWorktreeRecord; match: ReturnType<typeof matchChild> }
  >()
  for (const pty of ptys) {
    if (!pty.connected) {
      continue
    }
    const handles = getHandles(pty.ptyId)
    if (handles.length === 0) {
      continue
    }
    const childId = physicalWorkspaceOf(pty.worktreeId)
    const match = matchChild(childId, pty)
    const winCaseFallback =
      !match &&
      !lineageOf(childId) &&
      isWindowsAbsolutePathLike(splitWorktreeId(childId)?.worktreePath ?? '')
    if (!match && !winCaseFallback) {
      continue
    }
    for (const handle of handles) {
      byHandle.set(handle, { pty, match })
    }
  }
  if (byHandle.size === 0) {
    return
  }
  let rows: ActiveHandleWorkerRow[]
  try {
    const db = getDb()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Static SQL column aliases match ActiveHandleWorkerRow.
    rows = (db?.db
      .prepare(ACTIVE_WORKERS_BY_HANDLES_SQL)
      .all(JSON.stringify([...byHandle.keys()])) ?? []) as ActiveHandleWorkerRow[]
  } catch (error) {
    console.warn('Workspace removal could not read child worker activity', error)
    return
  }
  for (const row of rows) {
    const entry = row.agent_terminal_handle ? byHandle.get(row.agent_terminal_handle) : undefined
    if (
      !entry ||
      !row.worktree_id ||
      !ptyFiledIn(entry.pty.worktreeId, row.worktree_id, 'every') ||
      (row.process_incarnation &&
        entry.pty.incarnationId &&
        row.process_incarnation !== entry.pty.incarnationId)
    ) {
      continue
    }
    const hit = entry.match ?? matchChild(row.worktree_id, entry.pty)
    if (!hit) {
      continue
    }
    throw new LiveChildWorkerRemovalRefusalError(
      `Cannot remove ${labelOf(store, hit.target.id, hit.target.owner)}: child workspace ${labelOf(store, hit.childId, hit.childOwner)} has a running worker (task ${row.task_id}). Stop the worker or wait for it to finish, then retry.`
    )
  }
}
