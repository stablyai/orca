import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { workspaceCreationHostId } from '@/lib/workspace/ownership/workspace-creation-host-id'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { slugifyForWorkspaceName } from '../../../../../../shared/workspace/naming/workspace-name'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { adoptsCliConversations } from '../../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Project, ProjectHostSetup } from '../../../../../../shared/project/project-types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import { aiVaultSessionResumeInChatWorkspaceMatters } from './ai-vault-session-resume-in-chat'
import { resumeAiVaultSessionInNewChat } from './ai-vault-session-resume-in-chat-launch'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { supportsStructuredAgentSessionRename } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { normalizeAgentSessionConversationName } from '../../../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'

const DISPLAY_NAME_MAX_LENGTH = 80

type NewWorkspaceEligibilityState = {
  repos: readonly Repo[]
  getKnownWorktreeById: AppState['getKnownWorktreeById']
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
}

/** A folder project with Git members materializes a task folder at a new path, so only agents that resume anywhere can use it. */
function folderProjectHasGitMembers(
  state: Pick<NewWorkspaceEligibilityState, 'projects' | 'projectHostSetups'>,
  repo: Repo
): boolean {
  const hostId = getRepoExecutionHostId(repo)
  const setup = state.projectHostSetups.find(
    (entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === hostId)
  )
  const project = setup ? state.projects.find((entry) => entry.id === setup.projectId) : undefined
  return project?.members?.some((member) => member.kind === 'git') ?? false
}

/** A folder project's new workspace shares its path unless a Git-member task folder changes it; a git worktree does not, so folder-bound agents can't resume there. */
export function canResumeAiVaultSessionInNewWorkspace(
  state: NewWorkspaceEligibilityState,
  agent: AiVaultSession['agent'],
  sourceWorkspaceId: string
): boolean {
  const source = state.getKnownWorktreeById(sourceWorkspaceId)
  const repo = source ? state.repos.find((candidate) => candidate.id === source.repoId) : undefined
  if (!repo) {
    return false
  }
  const resumesAnywhere = !aiVaultSessionResumeInChatWorkspaceMatters(agent)
  if (!isFolderRepo(repo)) {
    return resumesAnywhere
  }
  return resumesAnywhere || !folderProjectHasGitMembers(state, repo)
}

/** Create a workspace under the chat's project, named after it, and adopt the chat there. */
export async function resumeAiVaultSessionInNewWorkspace(
  session: AiVaultSession,
  sourceWorkspaceId: string,
  displayTitle?: string
): Promise<StructuredAgentLaunchSettlement | null> {
  const store = useAppStore.getState()
  const source = store.getKnownWorktreeById(sourceWorkspaceId)
  if (
    !source ||
    !adoptsCliConversations(session.agent) ||
    !canResumeAiVaultSessionInNewWorkspace(store, session.agent, sourceWorkspaceId)
  ) {
    toast.error(
      translate(
        'auto.components.right.sidebar.AiVaultPanel.resumeInNewWorkspaceUnavailable',
        'This chat cannot be resumed in a new workspace.'
      )
    )
    return null
  }
  const title = (displayTitle ?? session.title).trim()
  const displayName = title.slice(0, DISPLAY_NAME_MAX_LENGTH) || undefined
  let createdWorkspaceId: string
  try {
    const created = await store.createWorktree(
      source.repoId,
      slugifyForWorkspaceName(title) || 'chat',
      undefined,
      // Why: one workspace per existing chat; rerunning project setup for each would be surprising.
      'skip',
      undefined,
      undefined,
      displayName,
      undefined,
      undefined,
      undefined,
      isTuiAgent(session.agent) ? session.agent : undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { executionHostId: workspaceCreationHostId(store, sourceWorkspaceId) }
    )
    createdWorkspaceId = created.worktree.id
  } catch (error) {
    toast.error(
      error instanceof Error
        ? error.message
        : translate(
            'auto.components.right.sidebar.AiVaultPanel.resumeInNewWorkspaceCreateFailed',
            'Could not create a workspace for this chat.'
          )
    )
    return null
  }
  const settlement = await resumeAiVaultSessionInNewChat(
    session,
    session.agent,
    createdWorkspaceId,
    createNonSecureContextUuid()
  )
  if (settlement?.kind === 'structured' && displayName) {
    await nameAdoptedChat(settlement.sessionId, displayName, session.executionHostId)
  }
  return settlement
}

/** Adopted chats open as "<Agent> Chat"; name them like their workspace so both read the same. */
async function nameAdoptedChat(
  sessionId: string,
  title: string,
  executionHostId: AiVaultSession['executionHostId']
): Promise<void> {
  const name = normalizeAgentSessionConversationName(title)
  const target = structuredAgentSessionTargetForHost(executionHostId)
  if (!name || !target || !(await supportsStructuredAgentSessionRename(target))) {
    return
  }
  try {
    // Why legacyAlias: a rename the user makes right after the chat opens must win over this automatic name.
    await callRuntimeRpc(target, 'agentSession.rename', { sessionId, name, legacyAlias: true })
  } catch (error) {
    // Why: the chat already opened; a missing name is cosmetic and the user can rename the tab.
    console.warn('[ai-vault-resume-in-new-workspace] naming the adopted chat failed', error)
  }
}
