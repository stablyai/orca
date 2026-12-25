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
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { countOpenRepoChatTabs, countOpenRepoTerminalTabs } from '@/store/repos/repo-worktree-ids'
import { worktreeBelongsToHost } from '@/store/repos/repo-host-identity'
import { getRecipeVmSshTargetForHost } from '@/runtime/ephemeral-vm/recipe-vm-managed-host'
import { RemovalUnsavedFilesNotice } from './RemovalUnsavedFilesNotice'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { projectRemovalTargets } from './removal-unsaved-files'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { resolveDeleteTargetGitContext } from './use-delete-worktree-status-hydration'
import { findDestructibleProjectVm } from '@/store/repos/recipe-vm-project-removal'
import { toastProjectRemovalFailure } from '@/store/repos/repo-removal-failure-toast'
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

type VmRemovalReview = {
  modal: Record<string, unknown>
  risk?: string
  runtimeId?: string
}

async function confirmProjectRemoval({
  repoId,
  hostId,
  root,
  modalData,
  reviewedRuntimeId,
  unsavedTargets,
  setVmReview,
  t
}: {
  repoId: string
  hostId: ExecutionHostId | null
  root: Worktree | undefined
  modalData: Record<string, unknown>
  reviewedRuntimeId?: string
  unsavedTargets: ReturnType<typeof projectRemovalTargets>
  setVmReview: (review: VmRemovalReview | null) => void
  t: ReturnType<typeof useTranslate>
}): Promise<void> {
  const matchesModal = (state: ReturnType<typeof useAppStore.getState>) =>
    state.activeModal === 'confirm-remove-folder' && state.modalData === modalData
  if (!matchesModal(useAppStore.getState())) {
    return
  }
  let confirmedVmRuntimeId = reviewedRuntimeId
  if (root && hostId && !confirmedVmRuntimeId) {
    setVmReview({ modal: modalData })
    let isCurrent = true
    const unsubscribe = useAppStore.subscribe((state) => {
      isCurrent = isCurrent && matchesModal(state)
    })
    try {
      const owner = await findDestructibleProjectVm(hostId, root.id)
      if (!isCurrent) {
        return
      }
      if (owner?.status === 'suspended') {
        throw new Error(
          t(
            'auto.components.sidebar.RemoveFolderDialog.wakeBeforeDelete',
            'This VM is asleep. Open its workspace to wake it, then retry deletion.'
          )
        )
      }
      if (owner) {
        const context = resolveDeleteTargetGitContext(root, useAppStore.getState().repos)
        const status = context
          ? await getRuntimeGitStatus(context, {
              includeLineStats: false,
              includeIgnored: true
            }).catch(() => null)
          : null
        if (!isCurrent) {
          return
        }
        const dirty =
          status &&
          (status.entries.length > 0 ||
            status.ignoredPaths?.length ||
            (status.upstreamStatus?.ahead ?? 0) > 0)
        const verified =
          status?.head &&
          !status.readError &&
          !status.didHitLimit &&
          status.upstreamStatus?.hasUpstream &&
          Number.isInteger(status.upstreamStatus.ahead)
        if (dirty || !verified) {
          setVmReview({
            modal: modalData,
            runtimeId: owner.id,
            risk: dirty
              ? t(
                  'auto.components.sidebar.RemoveFolderDialog.vmWorkAtRisk',
                  'This VM has local changes, ignored files or commits ahead of its upstream. Deleting it can permanently lose that work.'
                )
              : t(
                  'auto.components.sidebar.RemoveFolderDialog.vmWorkUnverified',
                  'Orca couldn’t verify that all VM work is backed up. Deleting it can permanently lose local files and commits.'
                )
          })
          return
        }
        confirmedVmRuntimeId = owner.id
      }
    } catch (error) {
      if (isCurrent) {
        setVmReview(null)
        toastProjectRemovalFailure(error, { hostUnreachable: false, removeLocally: () => {} })
      }
      return
    } finally {
      unsubscribe()
    }
  }
  // Require the opener’s host so same-ID rows on other hosts cannot be removed.
  if (repoId && hostId) {
    void appStoreActions.removeProject(repoId, {
      hostId,
      confirmedVmRuntimeId,
      errorFeedback: 'toast',
      confirmedDiscards: confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
    })
  }
  appStoreActions.closeModal()
}

const RemoveFolderDialog = React.memo(function RemoveFolderDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal

  const isOpen = activeModal === 'confirm-remove-folder'
  const [vmReview, setVmReview] = useState<VmRemovalReview | null>(null)
  const review = vmReview?.modal === modalData ? vmReview : null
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

  const onRecipeVmServer = useAppStoreKey(
    'runtimeEnvironments',
    (environments) => getRecipeVmSshTargetForHost(environments, hostId) !== null
  )

  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const root = (worktreesByRepo[repoId] ?? []).find(
    (worktree) =>
      worktree.hostId === hostId && worktree.ephemeralVmCheckoutMode === 'provisioned-root'
  )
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

  // Translate the whole sentence for reorderable locales, then restore emphasis at the name sentinel.
  const description =
    onRecipeVmServer || root || isRuntimeOwnedSshTargetId(sshConnectionId)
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
        : t(
            'auto.components.sidebar.RemoveFolderDialog.removeDescriptionLocal',
            'This only removes {{name}} from Orca. It is still on your disk.',
            { name: NAME_TOKEN }
          )
  const [descriptionBeforeName, descriptionAfterName] = description.split(NAME_TOKEN)

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        setVmReview(null)
        closeModal()
      }
    },
    [closeModal]
  )

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent surface="security" className="max-w-sm sm:max-w-sm" showCloseButton={false}>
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
        {review?.risk ? (
          <p role="alert" className="text-sm text-destructive">
            {review.risk}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.RemoveFolderDialog.d36883e046', 'Cancel')}
          </Button>
          <Button
            variant="destructive"
            disabled={Boolean(review && !review.risk)}
            onClick={() =>
              void confirmProjectRemoval({
                repoId,
                hostId,
                root,
                modalData,
                reviewedRuntimeId: review?.runtimeId,
                unsavedTargets,
                setVmReview,
                t
              })
            }
          >
            {review && !review.risk
              ? t('auto.components.sidebar.RemoveFolderDialog.checkingVm', 'Checking VM…')
              : review?.risk
                ? t('auto.components.sidebar.RemoveFolderDialog.deleteVmAnyway', 'Delete VM anyway')
                : t('auto.components.sidebar.RemoveFolderDialog.4dc5b5065b', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default RemoveFolderDialog
