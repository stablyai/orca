import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { resumeAiVaultSessionInNewChat } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { buildAiVaultResumeStartupForWorktree } from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import {
  dropDeletedRemoteResumeCwd,
  prepareAiVaultSessionForTerminalResume
} from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { describeAiVaultResumeFailure } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ProviderAppChat } from '../../../../../../shared/ai-vault/contracts/provider-app-chat-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { resolveAiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import { adoptsCliConversations } from '../../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'

async function findChatSession(chat: ProviderAppChat, repo: Repo): Promise<AiVaultSession | null> {
  const result = await window.api.aiVault.listSessions({
    scopePaths: [repo.path, chat.folder],
    scopeOnly: true,
    unlimited: true
  })
  return (
    result.sessions.find(
      (session) =>
        session.agent === chat.agent &&
        session.sessionId === chat.sessionId &&
        session.executionHostId === LOCAL_EXECUTION_HOST_ID
    ) ?? null
  )
}

// The workspace that ran the chat, else the project's own checkout, else whatever is open.
function targetWorktreeId(session: AiVaultSession, repo: Repo): string | null {
  const state = useAppStore.getState()
  const worktrees = Object.values(selectWorktreesByRepo(state) ?? {}).flat()
  const owned = resolveAiVaultSessionWorktreeInfo({
    session,
    repos: state.repos,
    worktrees,
    activeWorktreeId: state.activeWorktreeId
  })
  if (owned?.worktreeId) {
    return owned.worktreeId
  }
  const projectRoot = worktrees.find(
    (worktree) => worktree.repoId === repo.id && worktree.path === repo.path
  )
  return projectRoot?.id ?? worktrees.find((worktree) => worktree.repoId === repo.id)?.id ?? null
}

/** Opens an app's chat in Orca: its live Orca chat if there is one, else resumed as a new Orca chat. */
export async function openProviderAppChat(chat: ProviderAppChat, repo: Repo): Promise<void> {
  const session = await findChatSession(chat, repo).catch(() => null)
  if (!session) {
    toast.error(
      translate(
        'auto.components.sidebar.ProviderAppChatRow.transcriptMissing',
        'Orca could not find this chat’s transcript on disk.'
      )
    )
    return
  }
  if (session.structuredSession) {
    await activateAiVaultStructuredSession(session)
    return
  }
  const worktreeId = targetWorktreeId(session, repo)
  if (!worktreeId) {
    toast.error(
      translate(
        'auto.components.sidebar.ProviderAppChatRow.noWorkspace',
        'Add a workspace for this project before opening its chats.'
      )
    )
    return
  }
  if (adoptsCliConversations(session.agent)) {
    await resumeAiVaultSessionInNewChat(
      session,
      session.agent,
      worktreeId,
      createNonSecureContextUuid()
    )
    return
  }
  const prepared = await dropDeletedRemoteResumeCwd(
    await prepareAiVaultSessionForTerminalResume(session)
  )
  const startup = buildAiVaultResumeStartupForWorktree({
    state: useAppStore.getState(),
    worktreeId,
    session: prepared
  })
  await launchAiVaultSessionAndReveal({ agent: session.agent, worktreeId, ...startup }, (message) =>
    describeAiVaultResumeFailure(new Error(message), session.agent)
  )
}
