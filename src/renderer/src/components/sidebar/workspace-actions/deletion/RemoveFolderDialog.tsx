import React, { useCallback, useId, useMemo } from 'react'
import {
  Dialog,
  DialogContent,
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
  normalizeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { countOpenRepoChatTabs, countOpenRepoTerminalTabs } from '@/store/repos/repo-worktree-ids'
import { worktreeBelongsToHost } from '@/store/repos/repo-host-identity'
import { projectRemovalMayDestroyRecipeVm } from '@/store/repos/recipe-vm-project-removal'
import { useRemovalUnsavedFiles } from './use-removal-unsaved-files'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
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

// NUL cannot occur in project names, so translated name-token splitting is unambiguous.
const NAME_TOKEN = '\u0000'

const RemoveFolderDialog = React.memo(function RemoveFolderDialog() {
  const t = useTranslate()
  const lossId = useId()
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

  const sshConnectionId = useAppStoreKey(
    'repos',
    (repos) =>
      repos
        .find((repo) => repo.id === repoId && (!hostId || getRepoExecutionHostId(repo) === hostId))
        ?.connectionId?.trim() ?? null
  )
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const detectedWorktreesByRepo = useAppStore((s) => selectDetectedWorktreesByRepo(s))
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const mayDestroyRecipeVm = useMemo(
    () =>
      hostId !== null &&
      projectRemovalMayDestroyRecipeVm(
        { runtimeEnvironments, worktreesByRepo },
        { id: repoId, connectionId: sshConnectionId },
        hostId
      ),
    [hostId, repoId, runtimeEnvironments, sshConnectionId, worktreesByRepo]
  )
  const unsavedTargets = useMemo(
    () =>
      projectRemovalTargets(
        { worktreesByRepo, detectedWorktreesByRepo },
        repoId ? [{ repoId, hostId }] : []
      ),
    [detectedWorktreesByRepo, hostId, repoId, worktreesByRepo]
  )

  const unsavedFiles = useRemovalUnsavedFiles(unsavedTargets, isOpen)
  const unsavedCount = unsavedFiles.length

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
  const openChatCount = useAppStoreFields(
    ['worktreesByRepo', 'detectedWorktreesByRepo', 'unifiedTabsByWorktree'],
    (s) => (alsoOnWslHost && repoId && hostId ? countOpenRepoChatTabs(s, repoId, hostId) : 0)
  )

  const closesTerminals = unsavedCount === 0 && !mayDestroyRecipeVm && openTerminalCount > 0
  const hasLoss =
    alsoOnWslHost !== null || unsavedCount > 0 || mayDestroyRecipeVm || closesTerminals
  // The copy left after a WSL move says more, because its chats, history and automations stay behind.
  const wslCopySentence =
    alsoOnWslHost && !mayDestroyRecipeVm
      ? t(
          'auto.components.sidebar.RemoveFolderDialog.removeDescriptionLocal',
          'This only removes {{name}} from Orca. It is still on your disk.',
          { name: NAME_TOKEN }
        ).split(NAME_TOKEN)
      : null

  const handleConfirm = useCallback(() => {
    // Require the opener’s host so same-ID rows on other hosts cannot be removed.
    if (repoId && hostId) {
      const state = useAppStore.getState()
      // Only files counted on screen may be discarded; any other keeps its text and its recovery notice.
      const countedViewIds = new Set(
        unsavedFiles.flatMap(({ id }) => [id, ...editorBufferSiblingViewIds(state, id)])
      )
      const discards = confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
      void removeProject(repoId, {
        hostId,
        errorFeedback: 'toast',
        confirmedDiscards: new Map([...discards].filter(([id]) => countedViewIds.has(id)))
      })
    }
    closeModal()
  }, [closeModal, hostId, removeProject, repoId, unsavedFiles, unsavedTargets])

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
        aria-describedby={hasLoss ? lossId : undefined}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {wslCopySentence
              ? t('auto.components.sidebar.RemoveFolderDialog.b79b39d865', 'Remove Project')
              : t('common.removeNamed', 'Remove “{{name}}”?', { name: displayName })}
          </DialogTitle>
          {/* Always mounted so edits, a VM or terminals that appear later are announced. */}
          <div
            id={lossId}
            role="status"
            className="space-y-1.5 text-[13px] leading-normal [overflow-wrap:anywhere] empty:absolute"
          >
            {wslCopySentence ? (
              <p className="text-muted-foreground">
                {wslCopySentence[0]}
                <span className="font-medium text-foreground">{displayName}</span>
                {wslCopySentence[1]}
              </p>
            ) : null}
            {alsoOnWslHost && linkedWorkspaceCount > 0 ? (
              <p>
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
            {alsoOnWslHost && openTerminalCount > 0 ? (
              <p>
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
            {openChatCount > 0 ? <p>{wslMoveOpenChatsClose(openChatCount, t)}</p> : null}
            {alsoOnWslHost ? (
              <p className="text-muted-foreground">
                {wslMoveRemoveLeavesHistory(alsoOnWslHost, t)}
              </p>
            ) : null}
            {unsavedCount > 0 ? (
              <p>
                {t(
                  'auto.components.sidebar.RemoveFolderDialog.unsavedLost',
                  'Unsaved edits in {{count}} files will be lost.',
                  {
                    count: unsavedCount,
                    defaultValue_one: 'Unsaved edits in {{count}} file will be lost.'
                  }
                )}
              </p>
            ) : null}
            {mayDestroyRecipeVm ? (
              <p>
                {t(
                  'auto.components.sidebar.RemoveFolderDialog.vmMayDeleteFiles',
                  'Its VM recipe may delete the files.'
                )}
              </p>
            ) : null}
            {closesTerminals && !alsoOnWslHost ? (
              <p>
                {t(
                  'auto.components.sidebar.RemoveFolderDialog.closesTerminals',
                  'Closes {{count}} terminals.',
                  { count: openTerminalCount, defaultValue_one: 'Closes {{count}} terminal.' }
                )}
              </p>
            ) : null}
          </div>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.RemoveFolderDialog.d36883e046', 'Cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={handleConfirm}>
            {unsavedCount > 0
              ? t(
                  'auto.components.sidebar.RemoveFolderDialog.discardAndRemove',
                  'Discard and remove'
                )
              : t('auto.components.sidebar.RemoveFolderDialog.4dc5b5065b', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default RemoveFolderDialog
