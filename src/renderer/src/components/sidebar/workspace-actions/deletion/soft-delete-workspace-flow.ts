import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getExecutionHostIdForFolderWorkspace } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  toWorktreeRemovalTarget,
  type WorktreeRemovalTarget
} from '../../../../../../shared/worktree/removal/removal'
import {
  sleepWorktreeFailureKey,
  sleepWorktreesReportingFailures
} from '../sleep/sleep-worktree-flow'
import { blockRemovalForUnsavedFiles } from './removal-unsaved-files'
import { handoffFocusAfterSoftDelete, softDeleteIdentityKey } from './soft-delete-focus-handoff'
import {
  restoreDeletedWorkspaces,
  scheduleOverflowDeletedWorkspaceEviction,
  SOFT_DELETE_TOAST_ID,
  type RestorableWorkspaceRef
} from './deleted-workspaces-actions'

const inFlightSoftDeleteKeys = new Set<string>()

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

export async function softDeleteWorktrees(
  targets: readonly Worktree[]
): Promise<WorktreeRemovalTarget[]> {
  const deletable = targets.filter(
    (target) =>
      !target.isMainWorktree &&
      !inFlightSoftDeleteKeys.has(softDeleteIdentityKey(target.id, target.hostId))
  )
  if (deletable.length === 0) {
    return []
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
      return []
    }

    const sleepOutcome = await sleepWorktreesReportingFailures(
      deletable.map((target) => ({ worktreeId: target.id, hostId: target.hostId })),
      { markChatsAsleep: true }
    )
    const failedSleepKeys = new Set(sleepOutcome.failedWorktreeIds)
    if (sleepOutcome.errors.length > 0) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.sleepBeforeDeleteFailed',
          'Could not stop workspace before deleting'
        ),
        { description: sleepOutcome.errors.join('\n') }
      )
    }

    const ready = deletable.filter(
      (target) => !failedSleepKeys.has(sleepWorktreeFailureKey(target.id, target.hostId))
    )
    if (ready.length === 0) {
      return []
    }

    const state = useAppStore.getState()
    const baseTime = Date.now()
    const moved: RestorableWorkspaceRef[] = []
    const movedTargets: WorktreeRemovalTarget[] = []

    for (let index = 0; index < ready.length; index += 1) {
      const target = ready[index]
      const displayName = target.displayName || target.branch || target.path
      if (
        blockRemovalForUnsavedFiles(
          useAppStore.getState,
          [{ id: target.id, hostId: target.hostId }],
          displayName
        )
      ) {
        continue
      }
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
          displayName
        })
        movedTargets.push(toWorktreeRemovalTarget(target))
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
      return []
    }

    handoffFocusAfterSoftDelete(
      new Set(moved.map((item) => softDeleteIdentityKey(item.id, item.hostId)))
    )
    showSoftDeletedToast(moved)
    void scheduleOverflowDeletedWorkspaceEviction()
    return movedTargets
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

    const sleepOutcome = await sleepWorktreesReportingFailures(
      [{ worktreeId: workspaceKey, hostId: ownerHostId }],
      { markChatsAsleep: true }
    )
    if (
      sleepOutcome.failedWorktreeIds.includes(sleepWorktreeFailureKey(workspaceKey, ownerHostId))
    ) {
      toast.error(
        translate(
          'auto.components.sidebar.deletedWorkspaces.sleepBeforeDeleteFailed',
          'Could not stop workspace before deleting'
        ),
        { description: sleepOutcome.errors.join('\n') }
      )
      return false
    }
    if (
      blockRemovalForUnsavedFiles(
        useAppStore.getState,
        [{ id: workspaceKey, hostId: ownerHostId }],
        folder.name
      )
    ) {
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
