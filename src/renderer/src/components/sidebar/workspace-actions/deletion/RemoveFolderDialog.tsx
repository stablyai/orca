import React, { useCallback, useId, useMemo, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  getRepoExecutionHostId,
  isRuntimeOwnedSshTargetId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { countOpenChatTabs, countOpenTerminalTabs } from '@/store/repos/repo-worktree-ids'
import { worktreeBelongsToHost } from '@/store/repos/repo-host-identity'
import { getRecipeVmSshTargetForHost } from '@/runtime/ephemeral-vm/recipe-vm-managed-host'
import { RemovalUnsavedFilesNotice } from './RemovalUnsavedFilesNotice'
import {
  ProjectRemovalConfirmField,
  normalizeProjectRemovalConfirmName,
  typedProjectNameMatches
} from './ProjectRemovalConfirmField'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { projectRemovalTargets } from './removal-unsaved-files'
import { useRemovalLostTextLines, useRemovedTwinEntityIds } from './use-removal-lost-texts'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { useRemovedWslDistro } from '@/components/wsl-move/use-removed-wsl-distro'
import { removeWslMoveLeftOutFolder } from '@/components/wsl-move/wsl-move-left-out-project'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'
import {
  wslMoveOpenChatsClose,
  wslMoveRemoveLeavesHistory
} from '@/components/wsl-move/wsl-move-left-out-copy'

// NUL cannot occur in project names, so translated name-token splitting is unambiguous.
const NAME_TOKEN = '\u0000'
const NO_TARGETS: readonly WorktreePurgeTarget[] = []

function resolveRemoveFolderDescription({
  t,
  filesGone,
  folderWorkspaceId,
  onRecipeVmServer,
  sshConnectionId,
  sshHostLabel
}: {
  t: Translate
  filesGone: string | null
  folderWorkspaceId: string | null
  onRecipeVmServer: boolean
  sshConnectionId: string | null
  sshHostLabel: string | null
}): string {
  if (filesGone) {
    return t(
      'wslMove.offline.removeNotInstalled',
      'This only removes {{name}} from Orca. Its files were in {{distro}}, which WSL no longer lists as installed.',
      { name: NAME_TOKEN, distro: filesGone }
    )
  }
  if (folderWorkspaceId) {
    return t(
      'wslMove.leftOut.removeFolderConfirm',
      'This only removes {{name}} from Orca on this computer. Its files stay where they are, and its group’s Archive script doesn’t run.',
      { name: NAME_TOKEN }
    )
  }
  if (onRecipeVmServer || isRuntimeOwnedSshTargetId(sshConnectionId)) {
    return t(
      'auto.components.sidebar.RemoveFolderDialog.removeDescriptionVmRecipe',
      'This removes {{name}} from Orca. Its VM recipe determines whether the environment and its files are permanently deleted.',
      { name: NAME_TOKEN }
    )
  }
  if (sshHostLabel) {
    return t(
      'auto.components.sidebar.RemoveFolderDialog.removeDescriptionSsh',
      'This only removes {{name}} from Orca. Its files stay on {{host}} — re-add that SSH host to recover it.',
      { name: NAME_TOKEN, host: sshHostLabel }
    )
  }
  return t(
    'auto.components.sidebar.RemoveFolderDialog.removeDescriptionLocal',
    'This only removes {{name}} from Orca. It is still on your disk.',
    { name: NAME_TOKEN }
  )
}

function RemoveFolderDialogWarnings({
  linkedWorkspaceCount,
  openTerminalCount,
  openChatCount,
  lostTextLines,
  alsoOnWslHost,
  t
}: {
  linkedWorkspaceCount: number
  openTerminalCount: number
  openChatCount: number
  lostTextLines: readonly string[]
  alsoOnWslHost: string | null
  t: Translate
}): React.JSX.Element {
  return (
    <>
      {linkedWorkspaceCount > 0 ? (
        <p className="text-xs font-medium text-foreground">
          {t(
            'auto.components.sidebar.RemoveFolderDialog.linkedWorkspaceWarning',
            '{{count}} workspaces in this project will also be removed from Orca.',
            {
              count: linkedWorkspaceCount,
              defaultValue_one:
                '{{count}} workspace in this project will also be removed from Orca.'
            }
          )}
        </p>
      ) : null}
      {openTerminalCount > 0 ? (
        <p className="text-xs font-medium text-foreground">
          {t(
            'auto.components.sidebar.RemoveFolderDialog.openTerminalWarning',
            '{{count}} open terminals in this project will be closed.',
            {
              count: openTerminalCount,
              defaultValue_one: '{{count}} open terminal in this project will be closed.'
            }
          )}
        </p>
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
    </>
  )
}

function RemoveFolderDialogSession({
  repoId,
  folderWorkspaceId,
  displayName,
  hostId,
  alsoOnWslHost
}: {
  repoId: string
  folderWorkspaceId: string | null
  displayName: string
  hostId: ExecutionHostId | null
  alsoOnWslHost: string | null
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const closeModal = appStoreActions.closeModal
  const removeProject = appStoreActions.removeProject
  const [typedName, setTypedName] = useState('')
  const confirmFormId = useId()

  const confirmTargetName = normalizeProjectRemovalConfirmName(displayName)
  const requiresTypedConfirmation = !folderWorkspaceId && confirmTargetName.length > 0
  const isNameConfirmed =
    !requiresTypedConfirmation || typedProjectNameMatches(typedName, confirmTargetName)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => typedName !== '')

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
  const openTerminalCount = useAppStore((s) =>
    hostId
      ? countOpenTerminalTabs(
          s,
          unsavedTargets.map(({ id }) => id),
          removedTwinIds
        )
      : 0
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
  const description = resolveRemoveFolderDescription({
    t,
    filesGone,
    folderWorkspaceId,
    onRecipeVmServer,
    sshConnectionId,
    sshHostLabel
  })
  const [descriptionBeforeName, descriptionAfterName] = description.split(NAME_TOKEN)

  const handleConfirm = useCallback(() => {
    if (!isNameConfirmed) {
      return
    }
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
  }, [
    closeModal,
    displayName,
    folderWorkspaceId,
    hostId,
    isNameConfirmed,
    removeProject,
    repoId,
    unsavedTargets
  ])

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        closeModal()
      }
    },
    [closeModal]
  )

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent
        surface="security"
        className="max-w-sm sm:max-w-sm"
        showCloseButton={false}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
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
          <RemoveFolderDialogWarnings
            linkedWorkspaceCount={linkedWorkspaceCount}
            openTerminalCount={openTerminalCount}
            openChatCount={openChatCount}
            lostTextLines={lostTextLines}
            alsoOnWslHost={alsoOnWslHost}
            t={t}
          />
        </DialogHeader>
        <RemovalUnsavedFilesNotice targets={unsavedTargets} enabled />
        {requiresTypedConfirmation ? (
          <ProjectRemovalConfirmField
            formId={confirmFormId}
            expectedName={confirmTargetName}
            value={typedName}
            onChange={setTypedName}
            onSubmit={handleConfirm}
          />
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.RemoveFolderDialog.d36883e046', 'Cancel')}
          </Button>
          <Button
            type={requiresTypedConfirmation ? 'submit' : 'button'}
            form={requiresTypedConfirmation ? confirmFormId : undefined}
            variant="destructive"
            disabled={!isNameConfirmed}
            onClick={requiresTypedConfirmation ? undefined : handleConfirm}
          >
            {t('auto.components.sidebar.RemoveFolderDialog.4dc5b5065b', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const RemoveFolderDialog = React.memo(function RemoveFolderDialog() {
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')

  if (activeModal !== 'confirm-remove-folder') {
    return null
  }

  const repoId = typeof modalData.repoId === 'string' ? modalData.repoId : ''
  /** An offline WSL folder workspace, removed instead of a project. */
  const folderWorkspaceId =
    typeof modalData.folderWorkspaceId === 'string' ? modalData.folderWorkspaceId : null
  const displayName = typeof modalData.displayName === 'string' ? modalData.displayName : ''
  const hostId =
    typeof modalData.hostId === 'string' ? normalizeExecutionHostId(modalData.hostId) : null
  /** Set by the WSL move dialog when the distro's host has a project at the same folder. */
  const alsoOnWslHost = typeof modalData.alsoOnWslHost === 'string' ? modalData.alsoOnWslHost : null

  return (
    <RemoveFolderDialogSession
      key={`${repoId}:${folderWorkspaceId ?? ''}:${hostId ?? ''}:${displayName}`}
      repoId={repoId}
      folderWorkspaceId={folderWorkspaceId}
      displayName={displayName}
      hostId={hostId}
      alsoOnWslHost={alsoOnWslHost}
    />
  )
})

export default RemoveFolderDialog
