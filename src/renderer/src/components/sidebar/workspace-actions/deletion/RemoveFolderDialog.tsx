import React, { useCallback, useId, useMemo } from 'react'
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
  normalizeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { countOpenRepoChatTabs, countOpenRepoTerminalTabs } from '@/store/repos/repo-worktree-ids'
import { worktreeBelongsToHost } from '@/store/repos/repo-host-identity'
import { getRecipeVmSshTargetForHost } from '@/runtime/ephemeral-vm/recipe-vm-managed-host'
import { RemovalUnsavedFilesWarning } from './RemovalUnsavedFilesNotice'
import { useRemovalUnsavedFiles } from './use-removal-unsaved-files'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { projectRemovalTargets } from './removal-unsaved-files'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'
import {
  wslMoveOpenChatsClose,
  wslMoveRemoveLeavesHistory
} from '@/components/wsl-move/wsl-move-left-out-copy'

const RemoveFolderDialog = React.memo(function RemoveFolderDialog() {
  const t = useTranslate()
  const effectsId = useId()
  const unsavedWarningId = useId()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const removeProject = appStoreActions.removeProject

  const isOpen = activeModal === 'confirm-remove-folder'
  const repoId = typeof modalData.repoId === 'string' ? modalData.repoId : ''
  const displayName = typeof modalData.displayName === 'string' ? modalData.displayName : ''
  const hostId =
    typeof modalData.hostId === 'string' ? normalizeExecutionHostId(modalData.hostId) : null

  /** Set by the WSL move dialog when the distro's host has a project at the same folder. */
  const alsoOnWslHost = typeof modalData.alsoOnWslHost === 'string' ? modalData.alsoOnWslHost : null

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
      projectRemovalTargets(
        { worktreesByRepo, detectedWorktreesByRepo },
        repoId ? [{ repoId, hostId }] : []
      ),
    [detectedWorktreesByRepo, hostId, repoId, worktreesByRepo]
  )

  const unsavedFiles = useRemovalUnsavedFiles(unsavedTargets, isOpen)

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
    repoId && hostId ? countOpenRepoTerminalTabs(s, repoId, hostId) : 0
  )
  const workspaces =
    linkedWorkspaceCount > 0
      ? t('auto.components.sidebar.RemoveFolderDialog.workspaces', '{{count}} workspaces', {
          count: linkedWorkspaceCount,
          defaultValue_one: '{{count}} workspace'
        })
      : null
  const terminals =
    openTerminalCount > 0
      ? t('auto.components.sidebar.RemoveFolderDialog.terminals', '{{count}} terminals', {
          count: openTerminalCount,
          defaultValue_one: '{{count}} terminal'
        })
      : null
  const alsoRemoves =
    workspaces && terminals
      ? t(
          'auto.components.sidebar.RemoveFolderDialog.alsoRemovesAndCloses',
          'Also removes {{workspaces}} from Orca and closes {{terminals}}.',
          { workspaces, terminals }
        )
      : workspaces
        ? t(
            'auto.components.sidebar.RemoveFolderDialog.alsoRemoves',
            'Also removes {{workspaces}} from Orca.',
            { workspaces }
          )
        : terminals
          ? t(
              'auto.components.sidebar.RemoveFolderDialog.alsoCloses',
              'Also closes {{terminals}}.',
              { terminals }
            )
          : null

  const openChatCount = useAppStoreFields(
    ['worktreesByRepo', 'detectedWorktreesByRepo', 'unifiedTabsByWorktree'],
    (s) => (alsoOnWslHost && repoId && hostId ? countOpenRepoChatTabs(s, repoId, hostId) : 0)
  )

  const description =
    onRecipeVmServer || isRuntimeOwnedSshTargetId(sshConnectionId)
      ? t(
          'auto.components.sidebar.RemoveFolderDialog.removeDescriptionVmRecipe',
          'Removes it from Orca. Its VM recipe decides whether the environment and its files are permanently deleted.'
        )
      : sshHostLabel
        ? t(
            'auto.components.sidebar.RemoveFolderDialog.removeDescriptionSsh',
            'Only removes it from Orca. Its files stay on {{host}}. Add that SSH host again to recover it.',
            { host: sshHostLabel }
          )
        : t(
            'auto.components.sidebar.RemoveFolderDialog.removeDescriptionLocal',
            'Only removes it from Orca. It stays on your disk.'
          )

  const handleConfirm = useCallback(() => {
    // Require the opener’s host so same-ID rows on other hosts cannot be removed.
    if (repoId && hostId) {
      void removeProject(repoId, {
        hostId,
        errorFeedback: 'toast',
        confirmedDiscards: confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
      })
    }
    closeModal()
  }, [closeModal, hostId, removeProject, repoId, unsavedTargets])

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        closeModal()
      }
    },
    [closeModal]
  )

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        surface="security"
        size="confirm"
        scrollable
        aria-describedby={unsavedFiles.length > 0 ? `${effectsId} ${unsavedWarningId}` : effectsId}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {t('common.removeNamed', 'Remove “{{name}}”?', { name: displayName })}
          </DialogTitle>
          <div
            id={effectsId}
            className="space-y-1.5 text-[13px] leading-normal [overflow-wrap:anywhere]"
          >
            <DialogDescription>{description}</DialogDescription>
            {alsoRemoves ? <p>{alsoRemoves}</p> : null}
            {openChatCount > 0 ? <p>{wslMoveOpenChatsClose(openChatCount, t)}</p> : null}
            {alsoOnWslHost ? (
              <p className="text-muted-foreground">
                {wslMoveRemoveLeavesHistory(alsoOnWslHost, t)}
              </p>
            ) : null}
          </div>
        </DialogHeader>
        {/* Out of flow while empty, so it adds no gap yet still announces the files when they appear. */}
        <div role="status" className="empty:absolute">
          <RemovalUnsavedFilesWarning files={unsavedFiles} warningId={unsavedWarningId} />
        </div>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.RemoveFolderDialog.d36883e046', 'Cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={handleConfirm}>
            {t('auto.components.sidebar.RemoveFolderDialog.4dc5b5065b', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default RemoveFolderDialog
