import { toast } from 'sonner'
import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  collectDeletedWorkspaceEntries,
  resolveDeletedWorkspacesLimit,
  selectOverflowDeletedWorkspaces,
  type DeletedWorkspaceEntry
} from '../../../../../../shared/workspace/deleted-workspaces'
import { toWorktreeRemovalTarget } from '../../../../../../shared/worktree/removal/removal'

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

let evictionQueue: Promise<void> = Promise.resolve()

export function getDeletedWorkspaceEntriesFromState(): DeletedWorkspaceEntry[] {
  const state = useAppStore.getState()
  return collectDeletedWorkspaceEntries({
    worktrees: getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    repos: state.repos,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups
  })
}

export async function permanentlyDeleteTrashedWorkspace(
  entry: DeletedWorkspaceEntry,
  options: { silent?: boolean } = {}
): Promise<boolean> {
  const state = useAppStore.getState()
  if (entry.kind === 'folder') {
    const deleted = await state.deleteFolderWorkspace(entry.folderWorkspaceId, {
      executionHostId: entry.hostId
    })
    if (!deleted && !options.silent) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.permanentDeleteFailed',
          'Failed to permanently delete workspace'
        ),
        { description: entry.displayName }
      )
    }
    return deleted
  }
  const worktree = getWorktreeOnHostFromState(state, entry.id, entry.hostId)
  if (!worktree) {
    return true
  }
  const result = await state.removeWorktree(toWorktreeRemovalTarget(worktree), true, {
    suppressPreservedBranchToast: true
  })
  if (!result.ok) {
    if (!options.silent) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.permanentDeleteFailed',
          'Failed to permanently delete workspace'
        ),
        { description: result.error }
      )
    }
    return false
  }
  return true
}

/** Permanently removes the oldest trashed workspaces past the configured FIFO cap. */
export function scheduleOverflowDeletedWorkspaceEviction(): Promise<void> {
  const run = async (): Promise<void> => {
    const entries = getDeletedWorkspaceEntriesFromState()
    const limit = resolveDeletedWorkspacesLimit(
      useAppStore.getState().settings?.deletedWorkspacesLimit
    )
    const overflow = selectOverflowDeletedWorkspaces(entries, limit)
    for (const entry of overflow) {
      const ok = await permanentlyDeleteTrashedWorkspace(entry, { silent: true })
      if (!ok) {
        console.warn(`[deleted-workspaces] failed to evict overflow workspace ${entry.id}`)
      }
    }
  }
  evictionQueue = evictionQueue.then(run, run)
  return evictionQueue
}

export async function restoreDeletedWorkspaces(
  refs: readonly RestorableWorkspaceRef[],
  options: { openFirst?: boolean } = {}
): Promise<boolean> {
  if (refs.length === 0) {
    return false
  }
  const state = useAppStore.getState()
  const now = Date.now()
  let restoredFirst: RestorableWorkspaceRef | null = null
  let anyFailed = false

  for (const ref of refs) {
    const hostOptions = ref.hostId ? { executionHostId: ref.hostId } : undefined
    if (ref.kind === 'folder') {
      const ok = await state.updateFolderWorkspace(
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
      const result = await state.updateWorktreeMeta(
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
}

export async function emptyDeletedWorkspacesTrash(): Promise<{ removed: number; failed: number }> {
  const entries = getDeletedWorkspaceEntriesFromState()
  let removed = 0
  let failed = 0
  for (const entry of entries) {
    const ok = await permanentlyDeleteTrashedWorkspace(entry, { silent: true })
    if (ok) {
      removed += 1
    } else {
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
