import React, { useCallback, useMemo } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  getRepoExecutionHostId,
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { countOpenChatTabs, countOpenTerminalTabs } from '@/store/repos/repo-worktree-ids'
import { worktreeBelongsToHost } from '@/store/repos/repo-host-identity'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import type { AppState } from '@/store/types'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { getRecipeVmSshTargetForHost } from '@/runtime/ephemeral-vm/recipe-vm-managed-host'
import { RemovalUnsavedFilesNotice } from './RemovalUnsavedFilesNotice'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { projectRemovalTargets } from './removal-unsaved-files'
import { useRemovalLostTextLines, useRemovedTwinEntityIds } from './use-removal-lost-texts'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { useRemovedWslDistro } from '@/components/wsl-move/distro-offline/use-removed-wsl-distro'
import { removeWslMoveLeftOutFolder } from '@/components/wsl-move/move-dialog/wsl-move-left-out-project'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'
import { useCancelledDialogFocus } from '@/components/dismiss/use-cancelled-dialog-focus'
import {
  wslMoveOpenChatsClose,
  wslMoveRemoveLeavesHistory
} from '@/components/wsl-move/move-dialog/wsl-move-left-out-copy'

// NUL cannot occur in project names, so translated name-token splitting is unambiguous.
const NAME_TOKEN = '\u0000'
const NO_TARGETS: readonly WorktreePurgeTarget[] = []

/** The heading this dialog opens from can stand for the project's copies on several computers. */
function hasCopyOnOtherHost(
  state: Pick<AppState, 'repos' | 'projects' | 'projectHostSetups'>,
  repoId: string,
  hostId: ExecutionHostId
): boolean {
  const { setups } = getProjectHostSetupProjectionFromState(state)
  const removed = setups.find((setup) => setup.repoId === repoId && setup.hostId === hostId)
  return setups.some(
    (setup) => setup.projectId === removed?.projectId && setup.hostId !== removed.hostId
  )
}

const RemoveFolderDialog = React.memo(function RemoveFolderDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const { markCancelled, focusProps } = useCancelledDialogFocus()
  const removeProject = appStoreActions.removeProject

  const isOpen = activeModal === 'confirm-remove-folder'
  const repoId = typeof modalData.repoId === 'string' ? modalData.repoId : ''
  /** An offline WSL folder workspace, removed instead of a project. */
  const folderWorkspaceId =
    typeof modalData.folderWorkspaceId === 'string' ? modalData.folderWorkspaceId : null
  const displayName = typeof modalData.displayName === 'string' ? modalData.displayName : ''
  const hostId =
    typeof modalData.hostId === 'string' ? normalizeExecutionHostId(modalData.hostId) : null

  /** Set by the WSL move dialog when the distro's host has a project at the same folder. */
  const alsoOnWslHost = typeof modalData.alsoOnWslHost === 'string' ? modalData.alsoOnWslHost : null

  const filesGone = useRemovedWslDistro(repoId, folderWorkspaceId, hostId)

  // Remote files remain on the named host’s disk; ghost-host labels explain where recovery is possible.
  const sshConnectionId = useAppStoreKey(
    'repos',
    (repos) =>
      repos
        .find((repo) => repo.id === repoId && (!hostId || getRepoExecutionHostId(repo) === hostId))
        ?.connectionId?.trim() ?? null
  )
  const sshHostLabel = useAppStoreFields(['sshTargetLabels', 'removedSshTargetLabels'], (s) => {
    if (!sshConnectionId) {
      return null
    }
    return (
      s.sshTargetLabels.get(sshConnectionId) ??
      s.removedSshTargetLabels.get(sshConnectionId) ??
      sshConnectionId
    )
  })

  const namedHostLabel = useAppStoreFields(
    [...EXECUTION_HOST_LABEL_FIELDS, 'repos', 'projects', 'projectHostSetups'],
    (s) =>
      hostId && (hostId !== LOCAL_EXECUTION_HOST_ID || hasCopyOnOtherHost(s, repoId, hostId))
        ? selectExecutionHostDisplayLabel(s, hostId, { t })
        : null
  )

  const onRecipeVmServer = useAppStore(
    (s) =>
      getRecipeVmSshTargetForHost(s.runtimeEnvironments, hostId) !== null ||
      (selectWorktreesByRepo(s)[repoId] ?? []).some(
        (worktree) =>
          worktree.hostId === hostId && worktree.ephemeralVmCheckoutMode === 'provisioned-root'
      )
  )

  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const detectedWorktreesByRepo = useAppStore((s) => selectDetectedWorktreesByRepo(s))
  const unsavedTargets = useMemo(
    () =>
      folderWorkspaceId
        ? [{ id: folderWorkspaceKey(folderWorkspaceId), hostId: hostId ?? undefined }]
        : projectRemovalTargets(
            { worktreesByRepo, detectedWorktreesByRepo },
            repoId ? [{ repoId, hostId }] : []
          ),
    [detectedWorktreesByRepo, folderWorkspaceId, hostId, repoId, worktreesByRepo]
  )
  const projectTargets = folderWorkspaceId ? NO_TARGETS : unsavedTargets
  const removedTwinIds = useRemovedTwinEntityIds(projectTargets)
  const lostTextLines = useRemovalLostTextLines(
    unsavedTargets,
    repoId ? [{ repoId, hostId }] : undefined,
    removedTwinIds
  )

  // The main checkout is the project itself; every other row on this host leaves Orca with it (#17645).
  const linkedWorkspaceCount = useMemo(
    () =>
      hostId
        ? (worktreesByRepo[repoId] ?? []).filter(
            (worktree) => !worktree.isMainWorktree && worktreeBelongsToHost(worktree, hostId)
          ).length
        : 0,
    [hostId, repoId, worktreesByRepo]
  )
  const linkedWorkspaceWarning =
    linkedWorkspaceCount === 0
      ? null
      : t(
          'auto.components.sidebar.RemoveFolderDialog.linkedWorkspaceWarning',
          '{{count}} workspaces in this project will also be removed from Orca.',
          {
            count: linkedWorkspaceCount,
            defaultValue_one: '{{count}} workspace in this project will also be removed from Orca.'
          }
        )

  const openTerminalCount = useAppStore((s) =>
    hostId
      ? countOpenTerminalTabs(
          s,
          unsavedTargets.map(({ id }) => id),
          removedTwinIds
        )
      : 0
  )
  const openTerminalWarning =
    openTerminalCount === 0
      ? null
      : t(
          'auto.components.sidebar.RemoveFolderDialog.openTerminalWarning',
          '{{count}} open terminals in this project will be closed.',
          {
            count: openTerminalCount,
            defaultValue_one: '{{count}} open terminal in this project will be closed.'
          }
        )

  const openChatCount = useAppStoreFields(['unifiedTabsByWorktree'], (s) =>
    hostId
      ? countOpenChatTabs(
          s,
          unsavedTargets.map(({ id }) => id),
          removedTwinIds
        )
      : 0
  )

  // Translate the whole sentence for reorderable locales, then restore emphasis at the name sentinel.
  const description = filesGone
    ? t(
        'wslMove.offline.removeNotInstalled',
        'This only removes {{name}} from Orca. Its files were in {{distro}}, which WSL no longer lists as installed.',
        { name: NAME_TOKEN, distro: filesGone }
      )
    : folderWorkspaceId
      ? t(
          'wslMove.leftOut.removeFolderConfirm',
          'This only removes {{name}} from Orca on this computer. Its files stay where they are, and its group’s Archive script doesn’t run.',
          { name: NAME_TOKEN }
        )
      : onRecipeVmServer || isRuntimeOwnedSshTargetId(sshConnectionId)
        ? t(
            'auto.components.sidebar.RemoveFolderDialog.removeDescriptionVmRecipe',
            'This removes {{name}} from Orca. Its VM recipe determines whether the environment and its files are permanently deleted.',
            { name: NAME_TOKEN }
          )
        : sshHostLabel
          ? t(
              'auto.components.sidebar.RemoveFolderDialog.removeDescriptionSsh',
              'This only removes {{name}} from Orca. Its files stay on {{host}} — re-add that SSH host to recover it.',
              { name: NAME_TOKEN, host: sshHostLabel }
            )
          : namedHostLabel
            ? t(
                'sidebar.removeProject.onHostDescription',
                'This only removes {{name}} from Orca on {{host}}. Its files stay there.',
                { name: NAME_TOKEN, host: namedHostLabel }
              )
            : t(
                'auto.components.sidebar.RemoveFolderDialog.removeDescriptionLocal',
                'This only removes {{name}} from Orca. It is still on your disk.',
                { name: NAME_TOKEN }
              )
  const [descriptionBeforeName, descriptionAfterName] = description.split(NAME_TOKEN)

  const handleConfirm = useCallback(() => {
    // Require the opener’s host so same-ID rows on other hosts cannot be removed.
    if (folderWorkspaceId) {
      void removeWslMoveLeftOutFolder(
        folderWorkspaceId,
        displayName,
        confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
      )
    } else if (repoId && hostId) {
      void removeProject(repoId, {
        hostId,
        errorFeedback: 'toast',
        confirmedDiscards: confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
      })
    }
    closeModal()
  }, [closeModal, displayName, folderWorkspaceId, hostId, removeProject, repoId, unsavedTargets])

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        markCancelled()
        closeModal()
      }
    },
    [closeModal, markCancelled]
  )

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        surface="security"
        className="max-w-sm sm:max-w-sm"
        showCloseButton={false}
        {...focusProps}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {folderWorkspaceId
              ? t('auto.components.sidebar.WorktreeContextMenu.250de158fd', 'Remove Workspace')
              : t('auto.components.sidebar.RemoveFolderDialog.b79b39d865', 'Remove Project')}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {descriptionBeforeName}
            <span className="break-all font-medium text-foreground">{displayName}</span>
            {descriptionAfterName}
          </DialogDescription>
          {linkedWorkspaceWarning ? (
            <p className="text-xs font-medium text-foreground">{linkedWorkspaceWarning}</p>
          ) : null}
          {openTerminalWarning ? (
            <p className="text-xs font-medium text-foreground">{openTerminalWarning}</p>
          ) : null}
          {openChatCount > 0 ? (
            <p className="text-xs font-medium text-foreground">
              {wslMoveOpenChatsClose(openChatCount, t)}
            </p>
          ) : null}
          {lostTextLines.map((line) => (
            <p key={line} className="text-xs font-medium wrap-anywhere text-foreground">
              {line}
            </p>
          ))}
          {alsoOnWslHost ? (
            <p className="text-xs text-muted-foreground">
              {wslMoveRemoveLeavesHistory(alsoOnWslHost, t)}
            </p>
          ) : null}
        </DialogHeader>
        <RemovalUnsavedFilesNotice targets={unsavedTargets} enabled={isOpen} />
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.RemoveFolderDialog.d36883e046', 'Cancel')}
          </Button>
          <Button variant="destructive" onClick={handleConfirm}>
            {t('auto.components.sidebar.RemoveFolderDialog.4dc5b5065b', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default RemoveFolderDialog
