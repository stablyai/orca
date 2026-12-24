import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAiVaultOriginalPaneActions } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-original-pane-actions'
import { useAiVaultSessionLaunchActions } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-actions'
import { useAiVaultResumeCatalogs } from '@/components/right-sidebar/ai-vault/session-actions/use-ai-vault-resume-catalogs'
import {
  useAiVaultPanelSessionResume,
  useAiVaultResumeTargetState
} from '@/components/right-sidebar/ai-vault/session-actions/use-ai-vault-panel-session-resume'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { isWslStoredAiVaultSessionFile } from '../../../../../shared/ai-vault/resume/ai-vault-resume-target'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../../../../shared/file-access/cross-platform-path'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'

type ImportedChatCatalog = Pick<
  Parameters<typeof useAiVaultPanelSessionResume>[0],
  'sessions' | 'repos' | 'allWorktrees'
>

export function useOpenImportedChat(catalog: ImportedChatCatalog) {
  const t = useTranslate()
  const resumeTargetState = useAiVaultResumeTargetState()
  useAiVaultResumeCatalogs(LOCAL_EXECUTION_HOST_ID)
  const panes = useAiVaultOriginalPaneActions()
  // No active-workspace fallback: a global history row must stay with its original project.
  const resume = useAiVaultPanelSessionResume({
    ...catalog,
    workspaceId: null,
    resumeTargetState,
    getSessionPaneOwnerWorkspaceId: panes.getSessionPaneOwnerWorkspaceId
  })
  const launch = useAiVaultSessionLaunchActions({
    activeWorktree: null,
    activeWorktreeId: null,
    targetState: resumeTargetState,
    agentCmdOverrides: resumeTargetState.settings?.agentCmdOverrides
  })

  return (session: AiVaultSession): void => {
    const target = resume.getSessionResumeState(session)
    if (!target.blocked && target.worktreeId) {
      if (
        !session.structuredSession &&
        // A unique prompt match can still be a different chat in the same workspace.
        panes.getSessionPaneOwnerWorkspaceId(session) === target.worktreeId &&
        panes.getOriginalPaneTarget(session)?.worktreeId === target.worktreeId
      ) {
        void panes.jumpToOriginalPane(session)
        return
      }
      const chat = resume.getSessionResumeInChat(session)
      if (chat.available) {
        launch.handleResumeInNewChat(session, chat.workspaceId)
      } else {
        launch.handleResume(session, target.worktreeId)
      }
      return
    }

    const { cwd } = session
    // Transcript paths aren't trusted project registrations. Let the user confirm a local folder first.
    if (
      resume.getSessionWorktreeInfo(session)?.status === 'unavailable' &&
      cwd &&
      (isWindowsDesktopClient()
        ? isWindowsAbsolutePathLike(cwd) && cwd[1] === ':'
        : isPosixAbsolutePath(cwd)) &&
      !isWslStoredAiVaultSessionFile(session.filePath)
    ) {
      appStoreActions.openModal('confirm-add-project-from-folder', {
        folderPath: cwd,
        runtimeEnvironmentId: null
      })
      return
    }
    toast.error(
      t(
        'sidebar.importedChats.unavailable',
        'The original workspace is unavailable. Open it in Orca to resume this chat.'
      )
    )
  }
}
