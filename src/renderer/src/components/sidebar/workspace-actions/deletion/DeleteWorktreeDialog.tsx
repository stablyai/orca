import React, { useCallback, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { areRuntimePathsEqual } from '#shared/worktree/visibility/ownership'
import { isUnprovenancedLinkedGitWorktree } from './delete-worktree-flow'
import { toWorktreeDeleteIdentities, type WorktreeDeleteIdentity } from './worktree-delete-request'
import { DeleteWorktreeError } from './DeleteWorktreeError'
import { catalogRemovalHostId } from '@/lib/workspace/ownership/worktree-operation-route'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { runWorktreeDeletesInParallel } from './worktree-delete-execution'
import { resolveWorktreeDeleteDialogError } from './worktree-delete-error-display'
import { getWorkspaceDeleteLineage } from './workspace-delete-lineage'
import { DeleteWorktreeKeepChildren } from './DeleteWorktreeKeepChildren'
import { DeleteWorktreeLineageReview } from './DeleteWorktreeLineageReview'
import { DeleteWorktreeDialogFooter } from './DeleteWorktreeDialogFooter'
import { DeleteWorktreeDialogHeading } from './DeleteWorktreeDialogDescription'
import { DeleteWorktreeTargetPreview } from './DeleteWorktreeTargetPreview'
import { DeleteWorktreeChangesSummary } from './DeleteWorktreeChangesSummary'
import { DeleteWorktreeWarnings } from './DeleteWorktreeWarnings'
import { useRemovalUnsavedFiles } from './use-removal-unsaved-files'
import { persistDeleteWorktreeConfirmSkipPreference } from './delete-worktree-preference-toast'
import {
  countFolderWorkspaceDeletes,
  getDeleteWorktreeDialogCopy,
  getTaskDeletionReview,
  getDeleteWorktreeDialogTitle,
  getDeleteWorktreeLineageDialogDescription,
  isFolderWorkspaceDelete as getIsFolderWorkspaceDelete
} from './delete-worktree-dialog-copy'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { WorktreeRemovalTarget } from '#shared/worktree/removal/removal'
import { useDeleteWorktreeStatusHydration } from './use-delete-worktree-status-hydration'
import { useDeleteWorktreeDirtyChanges } from './use-delete-worktree-dirty-changes'
import { confirmsForcedDelete } from './delete-worktree-dirty-change-counts'
import { useDeleteWorktreeAtRiskLocalFiles } from './use-delete-worktree-at-risk-local-files'
import { useConfirmedWorktreeDeleteTargets } from './use-confirmed-worktree-delete-targets'
import { runLineageDeleteAll } from './delete-worktree-lineage-delete-all'
import { runDialogForceDelete } from './delete-worktree-dialog-force-delete'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import { useSidebarHostScopeOptions } from '../../worktree-list/controls/use-sidebar-host-scope-options'
import { translateHostDisplayLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { useDeleteWorktreeDialogTargets } from './use-delete-worktree-dialog-targets'
import { useDetachWorktreeDeleteChildren } from './use-detach-worktree-delete-children'
import { useDeleteWorktreeDialogDismissal } from './use-delete-worktree-dialog-dismissal'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { appStoreActions } from '@/store/actions'
import { useCancelledDialogFocus } from '@/components/dismiss/use-cancelled-dialog-focus'

/** `removable` is set when Orca can forget the worktree and leave its folder on this computer. */
function resolveKeepFolderRemoval(
  isSingleDelete: boolean,
  worktree: Worktree | undefined,
  repos: readonly Repo[]
): { isUnprovenanced: boolean; removable: Worktree | null } {
  if (!isSingleDelete || !worktree) {
    return { isUnprovenanced: false, removable: null }
  }
  const repo = findRepoOfTwinSafeWorktree(repos, worktree)
  const isUnprovenanced = isUnprovenancedLinkedGitWorktree(worktree, repo)
  const canKeepFolder =
    isUnprovenanced &&
    repo != null &&
    !isPairedWebClientWindow() &&
    getWorktreeExecutionHostId(worktree, repo) === LOCAL_EXECUTION_HOST_ID &&
    !areRuntimePathsEqual(worktree.path, repo.path)
  return { isUnprovenanced, removable: canKeepFolder ? worktree : null }
}

function RemoveFromOrcaButton({
  worktree,
  confirmedIdentities,
  disabled
}: {
  worktree: Worktree
  confirmedIdentities: readonly WorktreeDeleteIdentity[]
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const openRemoveFromOrca = (): void =>
    appStoreActions.openModal('forget-ssh-workspace', {
      worktreeId: worktree.id,
      worktreeDeleteIdentities:
        confirmedIdentities.length === 1
          ? confirmedIdentities
          : toWorktreeDeleteIdentities([worktree]),
      displayName: worktree.displayName,
      resolution: { kind: 'local-unprovenanced', executionHostId: LOCAL_EXECUTION_HOST_ID }
    })
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={disabled}
      onClick={openRemoveFromOrca}
    >
      {t('auto.components.sidebar.ForgetSshWorkspaceDialog.forget', 'Remove from Orca')}
    </Button>
  )
}

const DeleteWorktreeDialog = React.memo(function DeleteWorktreeDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const { closeModal, removeWorktree, clearWorktreeDeleteState } = appStoreActions
  const { markCancelled, focusProps } = useCancelledDialogFocus()
  const { updateSettingsOrThrow, openSettingsTarget, openSettingsPage } = appStoreActions
  const allWorktrees = useAllWorktrees()
  const repos = useAppStoreKey('repos')
  const worktreeLineageById = useAppStoreKey('worktreeLineageById')
  const { hostOptions } = useSidebarHostScopeOptions()
  const hostLabelById = useMemo(
    () => new Map(hostOptions.map((host) => [host.id, translateHostDisplayLabel(host, t)])),
    [hostOptions, t]
  )
  const isOpen = activeModal === 'delete-worktree'
  const worktreeId = typeof modalData.worktreeId === 'string' ? modalData.worktreeId : ''
  const worktreeIds = useMemo(
    () =>
      Array.isArray(modalData.worktreeIds)
        ? modalData.worktreeIds.filter((id): id is string => typeof id === 'string')
        : worktreeId
          ? [worktreeId]
          : [],
    [modalData.worktreeIds, worktreeId]
  )
  const {
    worktreeDeleteIdentities,
    lineageDeleteIdentities,
    lineagePreserveIdentities,
    resolveConfirmedTargets
  } = useConfirmedWorktreeDeleteTargets({
    worktreeIdentityData: modalData.worktreeDeleteIdentities,
    lineageIdentityData: modalData.lineageDeleteIdentities,
    preservationIdentityData: modalData.lineagePreserveIdentities,
    closeModal
  })
  const deleteStateTargets = useMemo(
    () =>
      worktreeDeleteIdentities.length > 0
        ? worktreeDeleteIdentities
        : worktreeIds.map((id) => ({ id, hostId: undefined })),
    [worktreeDeleteIdentities, worktreeIds]
  )
  const onDeleted =
    typeof modalData.onDeleted === 'function'
      ? (modalData.onDeleted as (targets: WorktreeRemovalTarget[]) => void)
      : null
  const forceOnConfirm = modalData.forceOnConfirm !== false
  const { worktree, worktrees } = useDeleteWorktreeDialogTargets({
    allWorktrees,
    worktreeDeleteIdentities,
    worktreeId,
    worktreeIds
  })
  const isBatchDelete = worktreeIds.length > 1
  const isFolderWorkspaceDelete = !isBatchDelete && getIsFolderWorkspaceDelete(repos, worktree)
  const deleteCopy = getDeleteWorktreeDialogCopy(
    {
      isBatchDelete,
      worktreeCount: worktrees.length,
      folderWorkspaceDeleteCount: countFolderWorkspaceDeletes(repos, worktrees),
      isFolderWorkspaceDelete,
      hasTaskFolder: worktrees.some((target) => target.taskFolderRoot)
    },
    t
  )
  const deleteStateByWorktreeId = useAppStoreKey('deleteStateByWorktreeId')
  const lineageDelete = useMemo(
    (): ReturnType<typeof getWorkspaceDeleteLineage> =>
      !isBatchDelete && worktree
        ? getWorkspaceDeleteLineage(worktree, allWorktrees, worktreeLineageById)
        : {
            descendants: [],
            directChildren: [],
            deleteAllTargets: [],
            lineageParentIdentityByIdentity: new Map()
          },
    [allWorktrees, isBatchDelete, worktree, worktreeLineageById]
  )
  // Git cannot remove the original clone with worktree remove; block it before the force-delete dead end.
  const isMainWorktree = !isBatchDelete && (worktree?.isMainWorktree ?? false)
  const childWorkspaceCount = lineageDelete.descendants.length
  const {
    preserveChildrenSelected,
    setPreserveChildren,
    isDetachingChildren,
    detachError,
    canPreserveChildren,
    detachChildren
  } = useDetachWorktreeDeleteChildren({
    isOpen,
    parent: worktree,
    lineage: lineageDelete,
    isFolderWorkspace: isFolderWorkspaceDelete,
    confirmedIdentities: lineagePreserveIdentities,
    resolveConfirmedTargets
  })
  const hasChildren = childWorkspaceCount > 0 || lineagePreserveIdentities.length > 1
  const hasLineageReview =
    !isMainWorktree && !isBatchDelete && (hasChildren || preserveChildrenSelected)
  const canDeleteAllLineage =
    !isMainWorktree && !isBatchDelete && lineageDelete.deleteAllTargets.length > 1
  const deleteAllLineage = canDeleteAllLineage && !preserveChildrenSelected
  const lineageFolderWorkspaceDeleteCount = useMemo(
    () => countFolderWorkspaceDeletes(repos, lineageDelete.deleteAllTargets),
    [lineageDelete.deleteAllTargets, repos]
  )
  const lineageDeleteDescription = getDeleteWorktreeLineageDialogDescription(
    {
      childWorkspaceCount,
      keepChildren: preserveChildrenSelected,
      isFolderWorkspaceDelete,
      deleteTargetCount: lineageDelete.deleteAllTargets.length,
      folderWorkspaceDeleteCount: lineageFolderWorkspaceDeleteCount,
      hasTaskFolder: lineageDelete.deleteAllTargets.some((target) => target.taskFolderRoot)
    },
    t
  )
  const isSingleDelete = !isBatchDelete && !hasLineageReview
  const { isUnprovenanced, removable } = resolveKeepFolderRemoval(isSingleDelete, worktree, repos)
  const allowSkipConfirm =
    isSingleDelete && !isUnprovenanced && modalData.allowSkipConfirm !== false
  const [isSavingForcePreference, setIsSavingForcePreference] = useState(false)
  const deleteTargets = useMemo(
    () => (deleteAllLineage ? lineageDelete.deleteAllTargets : worktrees),
    [deleteAllLineage, lineageDelete.deleteAllTargets, worktrees]
  )
  const deleteState = worktree
    ? getDeleteStateForWorktreeHost(worktree, deleteStateByWorktreeId)
    : undefined
  const isDeleting =
    isDetachingChildren ||
    deleteTargets.some(
      (target) => getDeleteStateForWorktreeHost(target, deleteStateByWorktreeId)?.isDeleting
    )
  const discardTargets = useMemo(
    () =>
      deleteTargets.map((row) => ({ id: row.id, hostId: catalogRemovalHostId({ repos }, row) })),
    [deleteTargets, repos]
  )
  const unsavedFiles = useRemovalUnsavedFiles(discardTargets, isOpen)
  const canForceDelete =
    !worktree?.taskFolderRoot && !isBatchDelete && (deleteState?.canForceDelete ?? false)
  const dialogError = resolveWorktreeDeleteDialogError({
    isMainWorktree,
    isBatchDelete,
    detachError,
    worktree,
    deleteState,
    t
  })
  const statuses = useDeleteWorktreeStatusHydration({
    isOpen,
    deleteTargets,
    visibleTargets: worktrees,
    repos
  })
  const directChildIdentities = useMemo(
    () => new Set(lineageDelete.directChildren.map(getWorktreeHostIdentity)),
    [lineageDelete.directChildren]
  )
  const atRiskLocalFilesByIdentity = useDeleteWorktreeAtRiskLocalFiles({
    isOpen,
    deleteTargets,
    repos
  })
  const dirtyChanges = useDeleteWorktreeDirtyChanges({
    deleteTargets,
    gitStatusByWorktreeIdentity: statuses,
    deleteStateByWorktreeId,
    repos
  })

  const { taskWarning, taskBlocked } = getTaskDeletionReview(deleteTargets, statuses, t)

  const handleOpenChange = useDeleteWorktreeDialogDismissal({
    isOpen,
    isDeleting,
    isSaving: isSavingForcePreference || isDetachingChildren,
    isBatchDelete,
    worktreeId,
    worktreeCount: worktrees.length,
    deleteStateTargets,
    clearWorktreeDeleteState,
    closeModal
  })

  const persistSkipConfirmPreference = useCallback(
    (): Promise<void> =>
      persistDeleteWorktreeConfirmSkipPreference({
        updateSettingsOrThrow,
        openSettingsPage,
        openSettingsTarget
      }),
    [openSettingsPage, openSettingsTarget, updateSettingsOrThrow]
  )

  const handleForceDeletedFromToast = useCallback(
    (deletedTarget: WorktreeRemovalTarget): void => onDeleted?.([deletedTarget]),
    [onDeleted]
  )

  const handleDelete = useCallback(
    (force = false) => {
      if (worktreeIds.length === 0) {
        return
      }
      const currentWorktrees = resolveConfirmedTargets(worktreeDeleteIdentities, worktreeIds.length)
      if (!currentWorktrees) {
        return
      }
      const confirmedDiscards = confirmUnsavedDiscard(useAppStore.getState, discardTargets)
      if (force) {
        runDialogForceDelete({
          worktreeId,
          currentWorktrees,
          removeWorktree,
          closeModal,
          onDeleted,
          confirmedDiscards
        })
      } else {
        // This modal already confirms destructive removal; dirty files it showed must not require a second Force Delete confirmation.
        const deletePromise = runWorktreeDeletesInParallel(currentWorktrees, {
          force: forceOnConfirm,
          mayForce: (target) => confirmsForcedDelete(repos, target, dirtyChanges),
          onForceDeleted: handleForceDeletedFromToast,
          confirmedDiscards
        })
        // The workspace card owns progress feedback; close this confirmation when deletion starts.
        closeModal()
        void deletePromise.then((deletedTargets) => {
          if (deletedTargets.length > 0) {
            onDeleted?.(deletedTargets)
          }
        })
      }
    },
    [
      closeModal,
      handleForceDeletedFromToast,
      forceOnConfirm,
      onDeleted,
      removeWorktree,
      worktreeIds.length,
      worktreeDeleteIdentities,
      worktreeId,
      resolveConfirmedTargets,
      discardTargets,
      dirtyChanges,
      repos
    ]
  )

  const handleDeleteAll = (): void => {
    runLineageDeleteAll({
      deleteAllTargetCount: lineageDelete.deleteAllTargets.length,
      lineageDeleteIdentities,
      lineageParentIdentityByIdentity: lineageDelete.lineageParentIdentityByIdentity,
      resolveConfirmedTargets,
      forceOnConfirm,
      mayForce: (target) => confirmsForcedDelete(repos, target, dirtyChanges),
      onForceDeleted: handleForceDeletedFromToast,
      closeModal,
      onDeleted,
      confirmedDiscards: confirmUnsavedDiscard(useAppStore.getState, discardTargets)
    })
  }

  const handleDetachAndDelete = (): void => {
    void detachChildren(() => handleDelete(canForceDelete))
  }

  const title = getDeleteWorktreeDialogTitle(
    {
      isBatchDelete,
      name: worktree?.displayName ?? '',
      worktreeCount: worktrees.length
    },
    t
  )
  const hasBody = !isMainWorktree && (isBatchDelete || Boolean(worktree))

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        markCancelled()
        handleOpenChange(open)
      }}
    >
      <DialogContent
        size={hasLineageReview ? 'form' : isBatchDelete ? 'list' : 'confirm'}
        surface="security"
        scrollable
        busy={isDeleting || isSavingForcePreference || isDetachingChildren}
        initialFocus="cancel"
        {...focusProps}
      >
        <DeleteWorktreeDialogHeading
          title={title}
          worktree={worktree}
          hostLabelById={hostLabelById}
          mainWorktreeBlocker={isMainWorktree ? deleteCopy.mainWorktreeBlocker : null}
          targetClassName={deleteCopy.targetClassName}
          targetName={isBatchDelete ? undefined : worktree?.displayName}
          description={(canDeleteAllLineage && lineageDeleteDescription) || deleteCopy.description}
        />

        <div className="min-w-0">
          {isMainWorktree ? null : hasLineageReview && worktree ? (
            <DeleteWorktreeLineageReview
              key={getWorktreeHostIdentity(worktree)}
              parent={worktree}
              descendants={lineageDelete.descendants}
              directChildIdentities={directChildIdentities}
              repos={repos}
              dirtyChanges={dirtyChanges}
              atRiskLocalFilesByIdentity={atRiskLocalFilesByIdentity}
              unsavedFiles={unsavedFiles}
              keepChildren={preserveChildrenSelected && canPreserveChildren}
            />
          ) : isBatchDelete ? (
            <div className="scrollbar-sleek flex h-48 max-h-[50vh] min-w-0 flex-col gap-3 overflow-y-auto *:shrink-0">
              <DeleteWorktreeTargetPreview
                isBatchDelete
                unsavedFileCount={unsavedFiles.length}
                worktree={worktree}
                worktrees={worktrees}
                collisionWorktrees={allWorktrees}
                hostLabelById={hostLabelById}
                deleteStateByWorktreeId={deleteStateByWorktreeId}
                changeCheckStatesByWorktreeId={dirtyChanges.checkStates}
                dirtyChangeCountsByWorktreeId={dirtyChanges.counts}
                dirtyChangePreviewsByWorktreeId={dirtyChanges.previews}
                atRiskLocalFilesByIdentity={atRiskLocalFilesByIdentity}
              />
            </div>
          ) : worktree ? (
            <DeleteWorktreeChangesSummary
              worktree={worktree}
              dirtyChanges={dirtyChanges}
              unsavedFiles={unsavedFiles}
              atRiskLocalFilesByIdentity={atRiskLocalFilesByIdentity}
            />
          ) : null}

          <DeleteWorktreeWarnings
            task={taskWarning}
            localFiles={atRiskLocalFilesByIdentity}
            itemClassName={hasBody ? 'pt-3' : undefined}
          />
          <Collapse open={Boolean(dialogError)}>
            {dialogError ? (
              <div className={hasBody || Boolean(taskWarning) ? 'pt-3' : undefined}>
                <DeleteWorktreeError {...dialogError} />
              </div>
            ) : null}
          </Collapse>
        </div>

        <DeleteWorktreeDialogFooter
          start={
            hasLineageReview ? (
              <DeleteWorktreeKeepChildren
                checked={preserveChildrenSelected}
                canKeep={canPreserveChildren}
                childrenChanged={!worktree || childWorkspaceCount === 0}
                disabled={isDeleting || isSavingForcePreference}
                onCheckedChange={setPreserveChildren}
              />
            ) : (
              removable && (
                <RemoveFromOrcaButton
                  worktree={removable}
                  confirmedIdentities={worktreeDeleteIdentities}
                  disabled={isDeleting || isSavingForcePreference}
                />
              )
            )
          }
          isMainWorktree={isMainWorktree}
          isDeleting={isDeleting || isSavingForcePreference}
          isDetachingChildren={isDetachingChildren}
          deleteDisabled={taskBlocked || (preserveChildrenSelected && !canPreserveChildren)}
          canForceDelete={canForceDelete}
          onForceDelete={
            preserveChildrenSelected ? handleDetachAndDelete : () => handleDelete(true)
          }
          onSavingChange={setIsSavingForcePreference}
          onDelete={
            preserveChildrenSelected
              ? handleDetachAndDelete
              : canDeleteAllLineage
                ? handleDeleteAll
                : handleDelete
          }
          onAlwaysDelete={
            allowSkipConfirm && !worktree?.taskFolderRoot ? persistSkipConfirmPreference : undefined
          }
        />
      </DialogContent>
    </Dialog>
  )
})

export default DeleteWorktreeDialog
