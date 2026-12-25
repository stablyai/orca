import React, { useCallback, useMemo, useState } from 'react'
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
import { RemovalUnsavedFilesNotice } from './RemovalUnsavedFilesNotice'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { projectRemovalTargets } from './removal-unsaved-files'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { resolveDeleteTargetGitContext } from './use-delete-worktree-status-hydration'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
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

const RemoveFolderDialog = React.memo(function RemoveFolderDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const removeProject = appStoreActions.removeProject

  const isOpen = activeModal === 'confirm-remove-folder'
  const [checkingVm, setCheckingVm] = useState(false)
  const [vmRisk, setVmRisk] = useState<string | null>(null)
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
    repoId && hostId ? countOpenRepoTerminalTabs(s, repoId, hostId) : 0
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

  const openChatCount = useAppStoreFields(
    ['worktreesByRepo', 'detectedWorktreesByRepo', 'unifiedTabsByWorktree'],
    (s) => (alsoOnWslHost && repoId && hostId ? countOpenRepoChatTabs(s, repoId, hostId) : 0)
  )

  const removesVm = onRecipeVmServer || isRuntimeOwnedSshTargetId(sshConnectionId)
  // Translate the whole sentence for reorderable locales, then restore emphasis at the name sentinel.
  const description = removesVm
    ? t(
        'auto.components.sidebar.RemoveFolderDialog.deleteVmDescription',
        'This permanently deletes the VM for {{name}} and its files.',
        { name: NAME_TOKEN }
      )
    : sshHostLabel
      ? t(
          'auto.components.sidebar.RemoveFolderDialog.removeDescriptionSsh',
          'This only removes {{name}} from Orca. Its files stay on {{host}} — re-add that SSH host to recover it.',
          { name: NAME_TOKEN, host: sshHostLabel }
        )
      : t(
          'auto.components.sidebar.RemoveFolderDialog.removeDescriptionLocal',
          'This only removes {{name}} from Orca. It is still on your disk.',
          { name: NAME_TOKEN }
        )
  const [descriptionBeforeName, descriptionAfterName] = description.split(NAME_TOKEN)

  const handleConfirm = useCallback(async () => {
    if (removesVm && !vmRisk) {
      setCheckingVm(true)
      const state = useAppStore.getState()
      try {
        const checks = await Promise.all(
          unsavedTargets.map(async ({ id, hostId: targetHostId }) => {
            const target = getWorktreeOnHostFromState(state, id, targetHostId)
            const context = target && resolveDeleteTargetGitContext(target, state.repos)
            return context
              ? getRuntimeGitStatus(context, { includeLineStats: false, includeIgnored: true })
              : null
          })
        )
        if (
          checks.some(
            (status) =>
              status &&
              (status.entries.length > 0 ||
                status.ignoredPaths?.length ||
                (status.upstreamStatus?.ahead ?? 0) > 0)
          )
        ) {
          setVmRisk(
            t(
              'auto.components.sidebar.RemoveFolderDialog.vmWorkAtRisk',
              'This VM has local changes, ignored files or commits ahead of its upstream. Deleting it can permanently lose that work.'
            )
          )
          return
        }
        if (
          checks.length === 0 ||
          checks.some(
            (status) =>
              !status?.head ||
              status.readError ||
              status.didHitLimit ||
              !status.upstreamStatus?.hasUpstream ||
              !Number.isInteger(status.upstreamStatus.ahead)
          )
        ) {
          throw new Error('VM checkout status unavailable')
        }
      } catch {
        setVmRisk(
          t(
            'auto.components.sidebar.RemoveFolderDialog.vmWorkUnverified',
            'Orca couldn’t verify that all VM work is backed up. Deleting it can permanently lose local files and commits.'
          )
        )
        return
      } finally {
        setCheckingVm(false)
      }
      if (useAppStore.getState().modalData !== modalData) {
        return
      }
    }
    // Require the opener’s host so same-ID rows on other hosts cannot be removed.
    if (repoId && hostId) {
      void removeProject(repoId, {
        hostId,
        confirmVmDestroy: removesVm,
        errorFeedback: 'toast',
        confirmedDiscards: confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
      })
    }
    closeModal()
  }, [closeModal, hostId, modalData, removeProject, removesVm, repoId, t, unsavedTargets, vmRisk])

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
        className="max-w-sm sm:max-w-sm"
        showCloseButton={false}
        initialFocus="cancel"
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t('auto.components.sidebar.RemoveFolderDialog.b79b39d865', 'Remove Project')}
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
          {alsoOnWslHost ? (
            <p className="text-xs text-muted-foreground">
              {wslMoveRemoveLeavesHistory(alsoOnWslHost, t)}
            </p>
          ) : null}
        </DialogHeader>
        <RemovalUnsavedFilesNotice targets={unsavedTargets} enabled={isOpen} />
        {vmRisk ? (
          <p role="alert" className="text-sm text-destructive">
            {vmRisk}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.RemoveFolderDialog.d36883e046', 'Cancel')}
          </Button>
          <Button variant="destructive" disabled={checkingVm} onClick={() => void handleConfirm()}>
            {checkingVm
              ? t('auto.components.sidebar.RemoveFolderDialog.checkingVm', 'Checking VM…')
              : vmRisk
                ? t('auto.components.sidebar.RemoveFolderDialog.deleteVmAnyway', 'Delete VM anyway')
                : removesVm
                  ? t('auto.components.sidebar.RemoveFolderDialog.deleteVm', 'Delete VM')
                  : t('auto.components.sidebar.RemoveFolderDialog.4dc5b5065b', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default RemoveFolderDialog
