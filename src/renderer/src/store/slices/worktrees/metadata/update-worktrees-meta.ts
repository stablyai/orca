import type { WorktreeMetaBatchUpdate } from './worktree-meta-update-options'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { runtimeTargetForWorktreeOwner } from '../listing/worktree-owner-target'
import { applyWorktreeUpdateBatch } from './worktree-meta-update-application'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  applyDetectedWorktreeUpdateBatch,
  findKnownWorktreeById,
  getFolderWorkspaceMetaUpdates
} from '../listing/detected-worktree-meta'
import {
  beginRowWrite,
  endRowWrite,
  failRowWrite,
  type UnsavedRowWrite
} from './unsaved-row-writes'
import { persistWorktreeMeta } from './worktree-meta-persist'
import { toastWorkspaceChangeNotSaved } from './workspace-change-not-saved-toast'
import { withPendingSidebarRowWrites } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { getIndexedWorktreesById } from '../listing/worktree-catalog-index'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

function getKnownOwnerHostIds(state: AppState, worktreeId: string): ExecutionHostId[] {
  const hostIds = new Set<ExecutionHostId>()
  for (const worktree of getIndexedWorktreesById(state.worktreesByRepo, worktreeId)) {
    const hostId = parseExecutionHostId(worktree.hostId)?.id
    if (hostId) {
      hostIds.add(hostId)
    }
  }
  return [...hostIds]
}

// One local drop can re-rank every known workspace, so an unreachable host stays quiet.
const onlyReorders = (updates: { manualOrder?: number }): boolean =>
  Object.keys(updates).every((key) => key === 'manualOrder')

/** One batch's writes to one host; undone together, as a re-rank can fail for thousands of rows. */
type HostBatch = {
  open: number
  failed: { worktreeId: string; rowWrites: UnsavedRowWrite[] }[]
}

function applyBatch(
  s: AppState,
  batch: readonly WorktreeMetaBatchUpdate[]
): AppState | Partial<AppState> {
  const nextWorktrees = applyWorktreeUpdateBatch(s.worktreesByRepo, batch)
  const nextDetectedWorktrees = applyDetectedWorktreeUpdateBatch(s.detectedWorktreesByRepo, batch)
  return nextWorktrees === s.worktreesByRepo && nextDetectedWorktrees === s.detectedWorktreesByRepo
    ? s
    : {
        ...(nextWorktrees !== s.worktreesByRepo
          ? { worktreesByRepo: nextWorktrees, sortEpoch: s.sortEpoch + 1 }
          : {}),
        ...(nextDetectedWorktrees !== s.detectedWorktreesByRepo
          ? { detectedWorktreesByRepo: nextDetectedWorktrees }
          : {})
      }
}

async function persistToOwners(
  state: AppState,
  { worktreeId, updates, executionHostId }: WorktreeMetaBatchUpdate
): Promise<void> {
  const ownerHostIds = executionHostId ? [executionHostId] : getKnownOwnerHostIds(state, worktreeId)
  await (ownerHostIds.length === 0
    ? persistWorktreeMeta(runtimeTargetForWorktreeOwner(state, worktreeId), worktreeId, updates)
    : Promise.all(
        ownerHostIds.map((hostId) => {
          const worktree = getIndexedWorktreesById(state.worktreesByRepo, worktreeId).find(
            (candidate) => candidate.hostId === hostId
          )
          return persistWorktreeMeta(
            runtimeTargetForWorktreeOwner(state, worktreeId, hostId),
            worktreeId,
            updates,
            hostId,
            worktree?.identity?.key
          )
        })
      ))
}

function beginRowWrites(before: AppState, entry: WorktreeMetaBatchUpdate): UnsavedRowWrite[] {
  const hostIds = entry.executionHostId ? [] : getKnownOwnerHostIds(before, entry.worktreeId)
  const targets = hostIds.length > 0 ? hostIds : [entry.executionHostId]
  return targets.flatMap(
    (executionHostId) => beginRowWrite(before, { ...entry, executionHostId }) ?? []
  )
}

function undoFailedWrites(set: AppStoreSet, get: AppStoreGet, failed: HostBatch['failed']): void {
  const state = get()
  const undo = failed.flatMap(({ rowWrites }) =>
    rowWrites.flatMap((rowWrite) => failRowWrite(state, rowWrite) ?? [])
  )
  if (undo.length > 0) {
    set((s) => applyBatch(s, undo))
  }
  // Shows a write that landed despite its error.
  for (const repoId of new Set(failed.map((write) => getRepoIdFromWorktreeId(write.worktreeId)))) {
    void get().fetchWorktrees(repoId)
  }
}

export function createUpdateWorktreesMeta(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['updateWorktreesMeta'] {
  const update: WorktreeSlice['updateWorktreesMeta'] = async (updates) => {
    if (updates.length === 0) {
      return { succeeded: [] }
    }

    const gitWorktreeUpdates: WorktreeMetaBatchUpdate[] = []
    const folderWorkspaceUpdates: {
      entry: WorktreeMetaBatchUpdate
      folderWorkspaceId: string
      executionHostId?: ExecutionHostId
      updates: ReturnType<typeof getFolderWorkspaceMetaUpdates>
    }[] = []
    for (const entry of updates) {
      const scope = parseWorkspaceKey(entry.worktreeId)
      if (scope?.type === 'folder') {
        const folderUpdates = getFolderWorkspaceMetaUpdates(entry.updates)
        if (Object.keys(folderUpdates).length > 0) {
          folderWorkspaceUpdates.push({
            entry,
            folderWorkspaceId: scope.folderWorkspaceId,
            executionHostId: entry.executionHostId,
            updates: folderUpdates
          })
        }
      } else {
        gitWorktreeUpdates.push(entry)
      }
    }

    const before = get()
    if (gitWorktreeUpdates.length > 0) {
      set((s) => applyBatch(s, gitWorktreeUpdates))
    }
    const hostBatches = new Map<ExecutionHostId | undefined, HostBatch>()
    const gitWrites = gitWorktreeUpdates.map((entry) => {
      const hostBatch = hostBatches.get(entry.executionHostId) ?? { open: 0, failed: [] }
      hostBatches.set(entry.executionHostId, hostBatch)
      hostBatch.open += 1
      return { entry, hostBatch, rowWrites: beginRowWrites(before, entry) }
    })

    const succeeded: WorktreeMetaBatchUpdate[] = []
    await Promise.all([
      ...folderWorkspaceUpdates.map(
        async ({ entry, folderWorkspaceId, executionHostId, updates }) => {
          let saved = false
          try {
            saved = await get().updateFolderWorkspace(folderWorkspaceId, updates, {
              executionHostId
            })
          } catch (err) {
            console.error('Failed to update folder workspace meta:', err)
          }
          if (saved) {
            succeeded.push(entry)
          } else if (!onlyReorders(updates)) {
            toastWorkspaceChangeNotSaved()
          }
        }
      ),
      ...gitWrites.map(async ({ entry, hostBatch, rowWrites }) => {
        const { worktreeId, updates } = entry
        try {
          await persistToOwners(get(), entry)
          rowWrites.forEach((rowWrite) => endRowWrite(rowWrite, true))
          succeeded.push(entry)
        } catch (err) {
          if (isRuntimeSelectorNotFoundError(err)) {
            rowWrites.forEach((rowWrite) => endRowWrite(rowWrite, false))
            void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
            return
          }
          console.error('Failed to update worktree meta:', err)
          if (!onlyReorders(updates)) {
            toastWorkspaceChangeNotSaved()
          }
          hostBatch.failed.push({ worktreeId, rowWrites })
        } finally {
          hostBatch.open -= 1
          if (hostBatch.open === 0) {
            undoFailedWrites(set, get, hostBatch.failed)
          }
        }
      })
    ])
    return { succeeded }
  }
  return (updates) =>
    withPendingSidebarRowWrites(
      () =>
        updates.map((entry) => ({
          ...entry,
          executionHostId:
            entry.executionHostId ?? findKnownWorktreeById(get(), entry.worktreeId)?.hostId
        })),
      () => update(updates)
    )
}
