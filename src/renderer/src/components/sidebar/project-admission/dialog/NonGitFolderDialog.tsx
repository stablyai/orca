import React, { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  resolveDismissedOnboardingFolderAgentLaunch,
  revealOnboardingFolderWithAgentLaunch
} from '@/store/onboarding/onboarding-folder-agent-launch'
import { markOnboardingProjectAdded } from '@/store/onboarding/onboarding-project-checklist'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { reportNonGitFolderAdd } from './non-git-folder-confirmation'
import { upsertAddedRepoWithProjectHostSetup } from '../completion/add-repo-store-upsert'
import { worktreeRefreshOptions } from '../host-selection/add-repo-runtime-owner'
import { addRuntimeSshRepo } from '@/runtime/hosts/ssh/runtime-ssh-target-management'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'
import type { FolderHandoff } from '../host-selection/use-add-repo-hosted-controller'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

// Only the paired server can add folder projects on its own SSH host.
async function addSshFolderProject(args: {
  connectionId: string
  runtimeEnvironmentId: string | null
  remotePath: string
  displayName: string
}): Promise<{
  repo: Repo
  ownerOptions: ReturnType<typeof worktreeRefreshOptions>
}> {
  if (!args.runtimeEnvironmentId) {
    throw new Error(
      translate(
        'auto.components.sidebar.NonGitFolderDialog.sshConnectionUnavailable',
        'SSH connection "{{connection}}" not found or not connected',
        { connection: args.connectionId }
      )
    )
  }
  const added = await addRuntimeSshRepo(args.runtimeEnvironmentId, {
    connectionId: args.connectionId,
    remotePath: args.remotePath,
    kind: 'folder',
    ...(args.displayName ? { displayName: args.displayName } : {})
  })
  return {
    repo: upsertAddedRepoWithProjectHostSetup(added, {
      runtimeEnvironmentId: args.runtimeEnvironmentId
    }).repo,
    ownerOptions: worktreeRefreshOptions(args.runtimeEnvironmentId)
  }
}

function isFolderHandoff(value: unknown): value is FolderHandoff {
  return (
    typeof value === 'object' &&
    value !== null &&
    'onPendingChange' in value &&
    typeof value.onPendingChange === 'function' &&
    'onProjectAdded' in value &&
    typeof value.onProjectAdded === 'function' &&
    (!('onCloseAutoFocus' in value) ||
      value.onCloseAutoFocus === undefined ||
      typeof value.onCloseAutoFocus === 'function')
  )
}

type NonGitFolderDialogProps = {
  hosted?: { data: Record<string, unknown>; pending: boolean; onDismiss: () => void }
}

const NonGitFolderDialog = React.memo(function NonGitFolderDialog({
  hosted
}: NonGitFolderDialogProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData', (data) => hosted?.data ?? data)
  const closeModal = hosted?.onDismiss ?? appStoreActions.closeModal
  const addNonGitFolder = appStoreActions.addNonGitFolder
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')

  const isOpen = Boolean(hosted) || activeModal === 'confirm-non-git-folder'
  const folderHandoff = isFolderHandoff(modalData.folderHandoff)
    ? modalData.folderHandoff
    : undefined
  const folderPath = typeof modalData.folderPath === 'string' ? modalData.folderPath : ''
  const connectionId = typeof modalData.connectionId === 'string' ? modalData.connectionId : ''
  const runtimeEnvironmentId =
    typeof modalData.runtimeEnvironmentId === 'string' ? modalData.runtimeEnvironmentId : ''
  const displayName = typeof modalData.displayName === 'string' ? modalData.displayName.trim() : ''
  const runtimeEnvironmentName =
    runtimeEnvironmentId &&
    (runtimeEnvironments.find((environment) => environment.id === runtimeEnvironmentId)?.name ||
      runtimeEnvironmentId)
  const checkedHostDescription = connectionId
    ? t(
        'auto.components.sidebar.NonGitFolderDialog.9a766f33ac',
        'This path was checked on the SSH host.'
      )
    : runtimeEnvironmentName
      ? t(
          'auto.components.sidebar.NonGitFolderDialog.79fd02cf5f',
          'This path was checked on {{hostName}}.',
          { hostName: runtimeEnvironmentName }
        )
      : t('auto.components.sidebar.NonGitFolderDialog.8851b77327', 'This path was checked locally.')

  // Why: Perforce workspaces have no .git but do have source control; skip the warning for them.
  const [perforceCheckedPath, setPerforceCheckedPath] = useState<string | null>(null)
  const checkKey = `${connectionId}|${runtimeEnvironmentId}|${folderPath}`
  const perforceCheckDone = perforceCheckedPath === checkKey

  const handleConfirm = useCallback(() => {
    if (!folderPath) {
      closeModal()
      return
    }
    folderHandoff?.onPendingChange(true)
    if (connectionId) {
      void (async () => {
        try {
          const stateBeforeAdd = useAppStore.getState()
          const { repo, ownerOptions } = await addSshFolderProject({
            connectionId,
            runtimeEnvironmentId: runtimeEnvironmentId || null,
            remotePath: folderPath,
            displayName
          })
          const hadProjectBeforeAdd = stateBeforeAdd.repos.length > 0
          const onboardingBeforeAdd = await markOnboardingProjectAdded('addedFolder')
          await appStoreActions.fetchWorktrees(repo.id, ownerOptions)
          if (folderHandoff) {
            await folderHandoff.onProjectAdded(repo.id, ownerOptions.executionHostId)
            return
          }
          // Reveal the synthetic folder workspace so successful adds show a visible result, matching local folders.
          const folderWorktree = selectWorktreesByRepo(useAppStore.getState())[repo.id]?.find(
            (worktree) => worktree.hostId === ownerOptions.executionHostId
          )
          if (folderWorktree) {
            // SSH adds can bypass addNonGitFolder after onboarding dismissal; resolve the default agent here too.
            const launch = await resolveDismissedOnboardingFolderAgentLaunch({
              worktreeId: folderWorktree.id,
              store: useAppStore.getState(),
              onboarding: onboardingBeforeAdd,
              hasExistingProject: hadProjectBeforeAdd,
              executionHostId: ownerOptions.executionHostId ?? connectionId
            })
            await revealOnboardingFolderWithAgentLaunch({
              worktreeId: folderWorktree.id,
              executionHostId: ownerOptions.executionHostId,
              launch
            })
          }
        } catch (err) {
          // Direct server calls bypass store error toasts; surface failures here.
          toast.error(
            err instanceof Error
              ? err.message
              : translate(
                  'auto.components.sidebar.NonGitFolderDialog.c49fb13492',
                  'Failed to add folder on this host'
                )
          )
        }
      })().finally(() => folderHandoff?.onPendingChange(false))
    } else {
      // Reported before closeModal, whose eviction would otherwise settle the waiting add as none.
      const added = addNonGitFolder(folderPath, {
        runtimeEnvironmentId: runtimeEnvironmentId || null,
        activateFolder: !folderHandoff,
        ...(displayName ? { displayName } : {})
      })
      reportNonGitFolderAdd(modalData, added)
      if (folderHandoff) {
        void added
          .then((repo) =>
            repo ? folderHandoff.onProjectAdded(repo.id, getRepoExecutionHostId(repo)) : undefined
          )
          .finally(() => folderHandoff.onPendingChange(false))
      }
    }
    if (!hosted) {
      closeModal()
    }
  }, [
    hosted,
    addNonGitFolder,
    closeModal,
    displayName,
    folderPath,
    folderHandoff,
    connectionId,
    runtimeEnvironmentId,
    modalData
  ])

  useEffect(() => {
    if (!isOpen || !folderPath || runtimeEnvironmentId || perforceCheckDone) {
      return
    }
    let cancelled = false
    void window.api.perforce
      .detectFolder({ folderPath, ...(connectionId ? { connectionId } : {}) })
      .then((result) => result.isWorkspace)
      .catch(() => false)
      .then((isPerforce) => {
        if (cancelled) {
          return
        }
        if (isPerforce) {
          handleConfirm()
        } else {
          setPerforceCheckedPath(checkKey)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    isOpen,
    folderPath,
    connectionId,
    runtimeEnvironmentId,
    perforceCheckDone,
    checkKey,
    handleConfirm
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
    <Dialog
      open={isOpen && (Boolean(runtimeEnvironmentId) || perforceCheckDone)}
      onOpenChange={handleOpenChange}
    >
      <DialogContent
        className="max-w-sm sm:max-w-sm"
        showCloseButton={false}
        onCloseAutoFocus={folderHandoff?.onCloseAutoFocus}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle size="compact">
            {t('auto.components.sidebar.NonGitFolderDialog.e52454b7f6', 'Open as Folder')}
          </DialogTitle>
          <DialogDescription size="compact">
            {t(
              'auto.components.sidebar.NonGitFolderDialog.8fba4b8cbb',
              "This folder isn't a Git repository. You'll have the editor, terminal, and search, but Git-based features won't be available."
            )}
            <span className="mt-2 block">{checkedHostDescription}</span>
          </DialogDescription>
        </DialogHeader>

        {folderPath && (
          <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
            <div className="break-all text-muted-foreground">{folderPath}</div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.NonGitFolderDialog.05b33a17a9', 'Cancel')}
          </Button>
          <Button disabled={hosted?.pending} onClick={handleConfirm}>
            {t('auto.components.sidebar.NonGitFolderDialog.e52454b7f6', 'Open as Folder')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default NonGitFolderDialog
