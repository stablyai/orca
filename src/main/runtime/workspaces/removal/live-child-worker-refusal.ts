import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey, workspaceKeyOfRow } from '#shared/workspace/identity/workspace-scope'
import {
  getWorktreePathBasenameFromId,
  rewriteWorktreeIdPath,
  splitWorktreeId
} from '#shared/worktree/id'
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

type LineageEdge = {
  childId: string
  parentWorkspaceKey: string
  parentInstanceId?: string | null
  childInstanceId?: string | null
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
    return store.getFolderWorkspaces().find((e) => e.id === p.folderWorkspaceId)?.name ?? id
  }
  return metaFor(store, id, hostId)?.displayName || getWorktreePathBasenameFromId(id) || id
}

export function assertNoLiveChildWorkerForRuntime(
  ownerStore: RuntimeStore | null,
  ptys: Iterable<RuntimePtyWorktreeRecord>,
  getHandles: (ptyId: string) => readonly string[],
  handleRecords: ReadonlyMap<string, { readonly ptyId: string | null }>,
  getDb: () => OrchestrationDb | null,
  targetIds: string | readonly string[],
  hostId?: ExecutionHostId
): void {
  if (!ownerStore) {
    return
  }
  const byKey = new Map(
    (typeof targetIds === 'string' ? [targetIds] : targetIds).map((id) => {
      const isFolder = parseWorkspaceKey(id)?.type === 'folder'
      const owner = isFolder
        ? undefined
        : (hostId ?? parseExecutionHostId(ownerStore.getWorktreeMeta(id)?.hostId)?.id)
      // Folder UUIDs are unique across hosts and explicitly allow cross-host child checkouts.
      return [normKey(workspaceKeyOfRow(id)), { id, isFolder, owner, fence: fenceFor(owner) }]
    })
  )
  const store =
    ownerStore.parts?.metadata?.savedLineageReader?.({ skipMalformed: true }) ?? ownerStore
  let foldedTargetChildren: Map<string, LineageEdge> | null = null
  const getFoldedTargetChildren = (): Map<string, LineageEdge> => {
    if (foldedTargetChildren) {
      return foldedTargetChildren
    }
    foldedTargetChildren = new Map()
    for (const [key, row] of Object.entries(store.getAllWorkspaceLineage())) {
      if (!byKey.has(normKey(row.parentWorkspaceKey))) {
        continue
      }
      const parsed = parseWorkspaceKey(key)
      const childId = parsed?.type === 'worktree' ? parsed.worktreeId : key
      foldedTargetChildren.set(normKey(key), {
        childId,
        parentWorkspaceKey: row.parentWorkspaceKey,
        parentInstanceId: row.parentInstanceId,
        childInstanceId: row.childInstanceId
      })
    }
    for (const [childId, legacy] of Object.entries(store.getAllWorktreeLineage())) {
      const parentWorkspaceKey = workspaceKeyOfRow(legacy.parentWorktreeId)
      const foldedKey = normKey(workspaceKeyOfRow(childId))
      if (!byKey.has(normKey(parentWorkspaceKey)) || foldedTargetChildren.has(foldedKey)) {
        continue
      }
      foldedTargetChildren.set(foldedKey, {
        childId,
        parentWorkspaceKey,
        parentInstanceId: legacy.parentWorktreeInstanceId,
        childInstanceId: legacy.worktreeInstanceId
      })
    }
    return foldedTargetChildren
  }
  const lineageOf = (id: string): LineageEdge | undefined => {
    const direct = store.getWorkspaceLineage(workspaceKeyOfRow(id))
    if (direct) {
      return {
        childId: id,
        parentWorkspaceKey: direct.parentWorkspaceKey,
        parentInstanceId: direct.parentInstanceId,
        childInstanceId: direct.childInstanceId
      }
    }
    const legacy = store.getWorktreeLineage(id)
    if (legacy) {
      return {
        childId: id,
        parentWorkspaceKey: workspaceKeyOfRow(legacy.parentWorktreeId),
        parentInstanceId: legacy.parentWorktreeInstanceId,
        childInstanceId: legacy.worktreeInstanceId
      }
    }
    if (isWindowsAbsolutePathLike(splitWorktreeId(id)?.worktreePath ?? '')) {
      return getFoldedTargetChildren().get(normKey(workspaceKeyOfRow(id)))
    }
    return undefined
  }
  // Collect minted handles of direct-child connected PTYs in memory first (zero DB open/query for unrelated work).
  type MatchedChildPty = {
    pty: RuntimePtyWorktreeRecord
    target: { id: string; owner?: ExecutionHostId }
    childId: string
    childOwner?: ExecutionHostId
  }
  const byHandle = new Map<string, MatchedChildPty>()
  const matchedByPtyId = new Map<string, MatchedChildPty>()
  for (const pty of ptys) {
    if (!pty.connected) {
      continue
    }
    const lineage = lineageOf(physicalWorkspaceOf(pty.worktreeId))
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
      : (metaFor(ownerStore, target.id, target.owner)?.instanceId ??
        (parent?.type === 'worktree'
          ? metaFor(ownerStore, parent.worktreeId, target.owner)?.instanceId
          : undefined))
    const childOwner: ExecutionHostId | undefined = pty.connectionId
      ? toSshExecutionHostId(pty.connectionId)
      : pty.ptyId.startsWith('remote:')
        ? undefined
        : LOCAL_EXECUTION_HOST_ID
    const childInst = metaFor(ownerStore, lineage.childId, childOwner)?.instanceId
    if (
      (lineage.parentInstanceId && targetInst && lineage.parentInstanceId !== targetInst) ||
      (lineage.childInstanceId && childInst && lineage.childInstanceId !== childInst)
    ) {
      continue
    }
    const match: MatchedChildPty = { pty, target, childId: lineage.childId, childOwner }
    matchedByPtyId.set(pty.ptyId, match)
    for (const handle of getHandles(pty.ptyId)) {
      byHandle.set(handle, match)
    }
  }
  // Include earlier handle identity records that still point to a matched connected PTY after handle rebinding.
  if (matchedByPtyId.size > 0) {
    for (const [handle, record] of handleRecords) {
      const match = record.ptyId ? matchedByPtyId.get(record.ptyId) : undefined
      if (match) {
        byHandle.set(handle, match)
      }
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
    const hit = row.agent_terminal_handle ? byHandle.get(row.agent_terminal_handle) : undefined
    if (
      !hit ||
      !row.worktree_id ||
      !ptyFiledIn(hit.pty.worktreeId, row.worktree_id, 'every') ||
      (row.process_incarnation &&
        hit.pty.incarnationId &&
        row.process_incarnation !== `${hit.pty.ptyId}:${hit.pty.incarnationId}`)
    ) {
      continue
    }
    throw new LiveChildWorkerRemovalRefusalError(
      `Cannot remove ${labelOf(ownerStore, hit.target.id, hit.target.owner)}: child workspace ${labelOf(ownerStore, hit.childId, hit.childOwner)} has a running worker (task ${row.task_id}). Stop the worker or wait for it to finish, then retry.`
    )
  }
}
