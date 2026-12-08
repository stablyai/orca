import { toast } from 'sonner'
import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreesById
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  collectDeletedWorkspaceEntries,
  isSoftDeletedWorkspace,
  resolveDeletedWorkspacesLimit,
  selectOverflowDeletedWorkspaces,
  type DeletedWorkspaceEntry
} from '../../../../../../shared/workspace/deleted-workspaces'
import { toWorktreeRemovalTarget } from '../../../../../../shared/worktree/removal/removal'
import { blockRemovalForUnsavedFiles } from './removal-unsaved-files'

export const SOFT_DELETE_TOAST_ID = 'soft-delete-workspace'

export type RestorableWorkspaceRef =
  | { kind: 'worktree'; id: string; hostId?: ExecutionHostId; displayName: string }
  | {
      kind: 'folder'
      id: string
      folderWorkspaceId: string
      hostId?: ExecutionHostId
      displayName: string
    }

type PermanentDeleteOutcome = 'deleted' | 'skipped' | 'failed'

// Serialize restore, permanent delete, eviction, and Empty Trash so removal never races restore.
let trashMutationQueue: Promise<void> = Promise.resolve()

function enqueueTrashMutation<T>(task: () => Promise<T>): Promise<T> {
  const result = trashMutationQueue.then(task, task)
  trashMutationQueue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

function trashEntryKey(entry: DeletedWorkspaceEntry): string {
  return `${entry.hostId ?? 'local'}|${entry.id}`
}

export function getDeletedWorkspaceEntriesFromState(): DeletedWorkspaceEntry[] {
  const state = useAppStore.getState()
  return collectDeletedWorkspaceEntries({
    worktrees: getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    repos: state.repos,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups
  })
}

function showPermanentDeleteFailedToast(description?: string): void {
  toast.error(
    translate(
      'auto.components.sidebar.deletedWorkspaces.permanentDeleteFailed',
      'Failed to permanently delete workspace'
    ),
    { description }
  )
}

async function permanentlyDeleteTrashedWorkspaceNow(
  entry: DeletedWorkspaceEntry,
  options: { silent?: boolean; allowFailedArchiveHook?: boolean } = {}
): Promise<PermanentDeleteOutcome> {
  const state = useAppStore.getState()
  if (entry.kind === 'folder') {
    const matchingFolders = selectFolderWorkspaces(state).filter(
      (folder) =>
        folder.id === entry.folderWorkspaceId &&
        (!entry.hostId || getFolderWorkspaceHostId(folder, state.projectGroups) === entry.hostId)
    )
    if (matchingFolders.length === 0) {
      return 'deleted'
    }
    if (matchingFolders.length > 1) {
      if (!options.silent) {
        showPermanentDeleteFailedToast(entry.displayName)
      }
      return 'failed'
    }
    if (!isSoftDeletedWorkspace(matchingFolders[0])) {
      return 'skipped'
    }
    const ownerHostId = getFolderWorkspaceHostId(matchingFolders[0], state.projectGroups)
    if (
      blockRemovalForUnsavedFiles(
        useAppStore.getState,
        [{ id: entry.id, hostId: ownerHostId }],
        matchingFolders[0].name || entry.displayName
      )
    ) {
      return 'skipped'
    }
    const deleted = await state.deleteFolderWorkspace(entry.folderWorkspaceId, {
      executionHostId: entry.hostId,
      ...(options.allowFailedArchiveHook ? { allowFailedArchiveHook: true } : {}),
      onDeleteAnyway: async () => {
        await permanentlyDeleteTrashedWorkspace(entry, { allowFailedArchiveHook: true })
      }
    })
    if (!deleted && !options.silent) {
      showPermanentDeleteFailedToast(entry.displayName)
    }
    return deleted ? 'deleted' : 'failed'
  }
  const allCopies = getIndexedWorktreesById(selectWorktreesByRepo(state), entry.id)
  const matchingCopies = entry.hostId
    ? allCopies.filter((row) => row.hostId === entry.hostId)
    : allCopies
  if (matchingCopies.length === 0) {
    return 'deleted'
  }
  const worktree = getWorktreeOnHostFromState(state, entry.id, entry.hostId)
  if (!worktree) {
    if (!options.silent) {
      showPermanentDeleteFailedToast(entry.displayName)
    }
    return 'failed'
  }
  if (!isSoftDeletedWorkspace(worktree)) {
    return 'skipped'
  }
  const result = await state.removeWorktree(toWorktreeRemovalTarget(worktree), true, {
    suppressPreservedBranchToast: true
  })
  if (!result.ok) {
    if (!options.silent) {
      showPermanentDeleteFailedToast(result.error)
    }
    return 'failed'
  }
  return 'deleted'
}

export async function permanentlyDeleteTrashedWorkspace(
  entry: DeletedWorkspaceEntry,
  options: { silent?: boolean; allowFailedArchiveHook?: boolean } = {}
): Promise<boolean> {
  const outcome = await enqueueTrashMutation(() =>
    permanentlyDeleteTrashedWorkspaceNow(entry, options)
  )
  return outcome === 'deleted'
}

/** Permanently removes the oldest trashed workspaces past the configured FIFO cap. */
export async function scheduleOverflowDeletedWorkspaceEviction(): Promise<void> {
  const attempted = new Set<string>()
  while (true) {
    const nextEntry = await enqueueTrashMutation(async () => {
      const entries = getDeletedWorkspaceEntriesFromState()
      const limit = resolveDeletedWorkspacesLimit(
        useAppStore.getState().settings?.deletedWorkspacesLimit
      )
      const overflow = selectOverflowDeletedWorkspaces(entries, limit)
      const candidate = overflow.find((entry) => !attempted.has(trashEntryKey(entry)))
      if (!candidate) {
        return null
      }
      attempted.add(trashEntryKey(candidate))
      const outcome = await permanentlyDeleteTrashedWorkspaceNow(candidate, { silent: true })
      if (outcome === 'failed') {
        console.warn(`[deleted-workspaces] failed to evict overflow workspace ${candidate.id}`)
      }
      return candidate
    })
    if (!nextEntry) {
      break
    }
  }
}

export async function restoreDeletedWorkspaces(
  refs: readonly RestorableWorkspaceRef[],
  options: { openFirst?: boolean } = {}
): Promise<boolean> {
  if (refs.length === 0) {
    return false
  }
  return enqueueTrashMutation(async () => {
    const now = Date.now()
    let restoredFirst: RestorableWorkspaceRef | null = null
    let anyFailed = false

    for (const ref of refs) {
      const currentState = useAppStore.getState()
      const hostOptions = ref.hostId ? { executionHostId: ref.hostId } : undefined
      if (ref.kind === 'folder') {
        const matchingFolders = selectFolderWorkspaces(currentState).filter(
          (folder) =>
            folder.id === ref.folderWorkspaceId &&
            (!ref.hostId ||
              getFolderWorkspaceHostId(folder, currentState.projectGroups) === ref.hostId)
        )
        if (matchingFolders.length !== 1 || !isSoftDeletedWorkspace(matchingFolders[0])) {
          anyFailed = true
          continue
        }
        const ok = await currentState.updateFolderWorkspace(
          ref.folderWorkspaceId,
          { isArchived: false, deletedAt: null, lastActivityAt: now },
          hostOptions
        )
        if (ok) {
          restoredFirst ??= ref
        } else {
          anyFailed = true
        }
      } else {
        const worktree = getWorktreeOnHostFromState(currentState, ref.id, ref.hostId)
        if (!worktree || !isSoftDeletedWorkspace(worktree)) {
          anyFailed = true
          continue
        }
        const result = await currentState.updateWorktreeMeta(
          ref.id,
          { isArchived: false, deletedAt: null, lastActivityAt: now },
          hostOptions
        )
        if (result.ok) {
          restoredFirst ??= ref
        } else {
          anyFailed = true
        }
      }
    }

    if (restoredFirst) {
      toast.dismiss(SOFT_DELETE_TOAST_ID)
      if (options.openFirst !== false) {
        activateAndRevealWorktree(restoredFirst.id, {
          navigationIntent: 'user-open',
          ...(restoredFirst.hostId ? { executionHostId: restoredFirst.hostId } : {})
        })
      }
    }
    if (anyFailed) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.restoreFailed',
          'Failed to restore workspace'
        )
      )
    }
    return restoredFirst !== null
  })
}

export async function emptyDeletedWorkspacesTrash(): Promise<{ removed: number; failed: number }> {
  const entries = getDeletedWorkspaceEntriesFromState()
  let removed = 0
  let failed = 0
  for (const entry of entries) {
    const outcome = await enqueueTrashMutation(() =>
      permanentlyDeleteTrashedWorkspaceNow(entry, { silent: true })
    )
    if (outcome === 'deleted') {
      removed += 1
    } else if (outcome === 'failed') {
      failed += 1
    }
  }
  if (failed > 0) {
    toast.error(
      translate(
        'auto.components.sidebar.deletedWorkspaces.emptyPartialFailed',
        'Could not permanently delete {{count}} workspace(s)',
        { count: failed }
      )
    )
  } else if (removed > 0) {
    toast(
      translate(
        'auto.components.sidebar.deletedWorkspaces.emptied',
        'Permanently deleted {{count}} workspace(s)',
        { count: removed }
      )
    )
  }
  return { removed, failed }
}
