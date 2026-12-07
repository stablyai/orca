import { toast } from 'sonner'
import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { getExecutionHostIdForFolderWorkspace } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { sleepWorktreesReportingFailures } from '../sleep/sleep-worktree-flow'
import { blockRemovalForUnsavedFiles } from './removal-unsaved-files'
import {
  restoreDeletedWorkspaces,
  scheduleOverflowDeletedWorkspaceEviction,
  SOFT_DELETE_TOAST_ID,
  type RestorableWorkspaceRef
} from './deleted-workspaces-actions'

const inFlightSoftDeleteKeys = new Set<string>()

function softDeleteIdentityKey(id: string, hostId?: ExecutionHostId | null): string {
  return `${hostId ?? 'local'}|${id}`
}

function selectNextVisibleWorkspaceAfterSoftDelete(removedKeys: ReadonlySet<string>): {
  id: string
  hostId?: ExecutionHostId
} | null {
  const state = useAppStore.getState()
  const activeId = state.activeWorktreeId
  if (
    !activeId ||
    !removedKeys.has(softDeleteIdentityKey(activeId, state.activeWorkspaceExecutionHostId))
  ) {
    return null
  }
  const allWorktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state))
  const removedWorktree = allWorktrees.find(
    (w) =>
      w.id === activeId &&
      (!state.activeWorkspaceExecutionHostId || w.hostId === state.activeWorkspaceExecutionHostId)
  )
  const candidates = allWorktrees.filter(
    (w) =>
      !removedKeys.has(softDeleteIdentityKey(w.id, w.hostId)) &&
      !w.isArchived &&
      (!removedWorktree || w.repoId === removedWorktree.repoId)
  )
  if (candidates.length > 0) {
    return { id: candidates[0].id, hostId: candidates[0].hostId }
  }
  const anyVisible = allWorktrees.find(
    (w) => !removedKeys.has(softDeleteIdentityKey(w.id, w.hostId)) && !w.isArchived
  )
  if (anyVisible) {
    return { id: anyVisible.id, hostId: anyVisible.hostId }
  }
  const visibleFolder = selectFolderWorkspaces(state).find(
    (folder) =>
      !folder.isArchived &&
      !removedKeys.has(softDeleteIdentityKey(folderWorkspaceKey(folder.id), folder.executionHostId))
  )
  if (visibleFolder) {
    return {
      id: folderWorkspaceKey(visibleFolder.id),
      hostId: visibleFolder.executionHostId ?? undefined
    }
  }
  return null
}

function handoffFocusAfterSoftDelete(removedKeys: ReadonlySet<string>): void {
  const state = useAppStore.getState()
  if (
    !state.activeWorktreeId ||
    !removedKeys.has(
      softDeleteIdentityKey(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
    )
  ) {
    return
  }
  const next = selectNextVisibleWorkspaceAfterSoftDelete(removedKeys)
  if (next) {
    activateAndRevealWorktree(next.id, {
      navigationIntent: 'user-open',
      ...(next.hostId ? { executionHostId: next.hostId } : {})
    })
  } else {
    state.setActiveWorktree(null)
  }
}

function showSoftDeletedToast(restorable: readonly RestorableWorkspaceRef[]): void {
  const title =
    restorable.length === 1
      ? translate(
          'auto.components.sidebar.deletedWorkspaces.movedSingle',
          'Moved "{{name}}" to Recently Deleted',
          { name: restorable[0].displayName }
        )
      : translate(
          'auto.components.sidebar.deletedWorkspaces.movedMultiple',
          'Moved {{count}} workspaces to Recently Deleted',
          { count: restorable.length }
        )
  toast(title, {
    id: SOFT_DELETE_TOAST_ID,
    action: {
      label: translate('auto.components.sidebar.deletedWorkspaces.undo', 'Undo'),
      onClick: () => {
        void restoreDeletedWorkspaces(restorable, { openFirst: true })
      }
    }
  })
}

export async function softDeleteWorktrees(targets: readonly Worktree[]): Promise<boolean> {
  const deletable = targets.filter((target) => {
    if (target.isMainWorktree) {
      return false
    }
    return !inFlightSoftDeleteKeys.has(softDeleteIdentityKey(target.id, target.hostId))
  })
  if (deletable.length === 0) {
    return false
  }
  const claimedKeys = deletable.map((target) => softDeleteIdentityKey(target.id, target.hostId))
  for (const key of claimedKeys) {
    inFlightSoftDeleteKeys.add(key)
  }
  try {
    const unsavedLabel =
      deletable.length === 1
        ? deletable[0].displayName || deletable[0].branch
        : `${deletable.length} workspaces`
    if (
      blockRemovalForUnsavedFiles(
        useAppStore.getState,
        deletable.map((target) => ({ id: target.id, hostId: target.hostId })),
        unsavedLabel
      )
    ) {
      return false
    }

    const sleepOutcome = await sleepWorktreesReportingFailures(
      deletable.map((target) => target.id),
      { markChatsAsleep: true }
    )
    const failedSleepIds = new Set(sleepOutcome.failedWorktreeIds)
    if (sleepOutcome.errors.length > 0) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.sleepBeforeDeleteFailed',
          'Could not stop workspace before deleting'
        ),
        { description: sleepOutcome.errors.join('\n') }
      )
    }

    const ready = deletable.filter((target) => !failedSleepIds.has(target.id))
    if (ready.length === 0) {
      return false
    }

    const state = useAppStore.getState()
    const baseTime = Date.now()
    const moved: RestorableWorkspaceRef[] = []

    for (let index = 0; index < ready.length; index += 1) {
      const target = ready[index]
      const hostOptions = target.hostId ? { executionHostId: target.hostId } : undefined
      const result = await state.updateWorktreeMeta(
        target.id,
        { isArchived: true, deletedAt: baseTime + index },
        hostOptions
      )
      if (result.ok) {
        moved.push({
          kind: 'worktree',
          id: target.id,
          ...(target.hostId ? { hostId: target.hostId } : {}),
          displayName: target.displayName || target.branch || target.path
        })
      } else {
        toast.error(
          translate(
            'auto.components.sidebar.deletedWorkspaces.moveFailed',
            'Failed to move workspace to Recently Deleted'
          ),
          { description: result.error }
        )
      }
    }

    if (moved.length === 0) {
      return false
    }

    handoffFocusAfterSoftDelete(
      new Set(moved.map((item) => softDeleteIdentityKey(item.id, item.hostId)))
    )
    showSoftDeletedToast(moved)
    void scheduleOverflowDeletedWorkspaceEviction()
    return true
  } finally {
    for (const key of claimedKeys) {
      inFlightSoftDeleteKeys.delete(key)
    }
  }
}

export async function softDeleteFolderWorkspace(
  folderWorkspaceId: string,
  executionHostId?: ExecutionHostId
): Promise<boolean> {
  const state = useAppStore.getState()
  const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
  const ownerHostId = getExecutionHostIdForFolderWorkspace(
    state,
    folderWorkspaceId,
    executionHostId
  )
  const claimedKey = softDeleteIdentityKey(workspaceKey, ownerHostId)
  if (inFlightSoftDeleteKeys.has(claimedKey)) {
    return false
  }
  const folder = selectFolderWorkspaces(state).find((item) => item.id === folderWorkspaceId)
  if (!folder) {
    return false
  }
  inFlightSoftDeleteKeys.add(claimedKey)
  try {
    if (
      blockRemovalForUnsavedFiles(
        useAppStore.getState,
        [{ id: workspaceKey, hostId: ownerHostId }],
        folder.name
      )
    ) {
      return false
    }

    const sleepOutcome = await sleepWorktreesReportingFailures([workspaceKey], {
      markChatsAsleep: true
    })
    if (sleepOutcome.failedWorktreeIds.includes(workspaceKey)) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.sleepBeforeDeleteFailed',
          'Could not stop workspace before deleting'
        ),
        { description: sleepOutcome.errors.join('\n') }
      )
      return false
    }

    const hostOptions = executionHostId ? { executionHostId } : undefined
    const ok = await state.updateFolderWorkspace(
      folderWorkspaceId,
      { isArchived: true, deletedAt: Date.now() },
      hostOptions
    )
    if (!ok) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.moveFailed',
          'Failed to move workspace to Recently Deleted'
        )
      )
      return false
    }

    const moved: RestorableWorkspaceRef = {
      kind: 'folder',
      id: workspaceKey,
      folderWorkspaceId,
      ...(ownerHostId ? { hostId: ownerHostId } : {}),
      displayName: folder.name
    }
    handoffFocusAfterSoftDelete(new Set([claimedKey]))
    showSoftDeletedToast([moved])
    void scheduleOverflowDeletedWorkspaceEviction()
    return true
  } finally {
    inFlightSoftDeleteKeys.delete(claimedKey)
  }
}
