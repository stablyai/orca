import {
  readRuntimeHostStatusEntry,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostContactForEntry } from '../../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import {
  hostCapabilitiesFrom,
  worktreeLaunchWorkspace,
  type AgentLaunchRouteArgs
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import {
  awaitStructuredRouteHostAnswer,
  structuredAgentSessionLaunchFeasible,
  type AgentSessionStructuredFeasibilityRequest
} from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store/index'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { HOST_ANSWER_WAIT_MS } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import {
  adoptsCliConversations,
  CLI_CONVERSATION_ADOPTING_AGENTS,
  hostSupportsCliConversationResume
} from '../../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import {
  STRUCTURED_AGENT_SESSION_RESUME_LINKED_CWD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_SUBFOLDER_CWD_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { resolveAiVaultTargetWorkspacePath } from '@/lib/agent-session/resume/history/ai-vault-session-launch-target'
import {
  resolveAiVaultSessionResumeInChatEligibility,
  aiVaultSessionResumeInChatWorkspaceMatters,
  aiVaultSessionCwdInWorkspace,
  type AiVaultResumeInChatEligibility
} from './ai-vault-session-resume-in-chat'
import {
  resolveAiVaultHistorySessionResumeState,
  type AiVaultSessionResumeState,
  type AiVaultSessionResumeTargetState
} from '@/lib/agent-session/resume/history/ai-vault-session-resume'

export function resolveAiVaultSessionResumeInChatForWorkspace(args: {
  session: AiVaultSession
  resumeState: AiVaultSessionResumeState
  activeWorkspaceId: string | null
  targetState: AiVaultSessionResumeTargetState
  settings: AgentSessionStructuredFeasibilityRequest['settings']
}): AiVaultResumeInChatEligibility {
  const targetWorkspaceId = args.resumeState.usesSessionWorktree
    ? args.resumeState.worktreeId
    : (args.resumeState.worktreeId ?? args.activeWorkspaceId)
  const state = useAppStore.getState()
  // Like terminal resume, native resume requires the recording host, which also owns capability checks.
  const targetOwner = targetWorkspaceId
    ? resolveStructuredAgentSessionOwner(state, targetWorkspaceId)
    : null
  const targetWorkspacePath =
    targetWorkspaceId && targetOwner
      ? resolveAiVaultTargetWorkspacePath(args.targetState, targetWorkspaceId, targetOwner)
      : null
  const workspaceMatters = aiVaultSessionResumeInChatWorkspaceMatters(args.session.agent)
  const aliasDependent =
    args.session.agent !== 'pi' &&
    workspaceMatters &&
    aiVaultSessionCwdInWorkspace(args.session.cwd, targetWorkspacePath) !== 'same'
  const subfolderDependent =
    workspaceMatters &&
    aiVaultSessionCwdInWorkspace(args.session.cwd, targetWorkspacePath, args.session.cwdAliases) ===
      'inside'
  const capabilities = targetOwner ? hostCapabilitiesFrom(readRuntimeStatuses(), targetOwner) : null
  const eligibility = resolveAiVaultSessionResumeInChatEligibility({
    session: args.session,
    targetWorkspaceId,
    targetWorkspacePath,
    structuredRouteAvailable:
      targetOwner === normalizeExecutionHostId(args.session.executionHostId) &&
      (!aliasDependent ||
        capabilities?.includes(STRUCTURED_AGENT_SESSION_RESUME_LINKED_CWD_RUNTIME_CAPABILITY) ===
          true) &&
      (!subfolderDependent ||
        capabilities?.includes(STRUCTURED_AGENT_SESSION_RESUME_SUBFOLDER_CWD_RUNTIME_CAPABILITY) ===
          true) &&
      hostSupportsCliConversationResume(args.session.agent, capabilities)
  })
  if (!eligibility.available || !targetOwner || !adoptsCliConversations(args.session.agent)) {
    return eligibility
  }
  const workspace = worktreeLaunchWorkspace(eligibility.workspaceId)
  const agents = CLI_CONVERSATION_ADOPTING_AGENTS[args.session.agent]
  if (
    agents.some((agent) =>
      structuredAgentSessionLaunchFeasible(state, { agent, workspace, settings: args.settings })
    )
  ) {
    return eligibility
  }
  return {
    available: false,
    reason: 'workspace',
    waitForHost: () =>
      waitForResumeCatalog(targetOwner, { agent: agents[0], workspace, preferredSurface: 'chat' })
  }
}

function waitForResumeCatalog(
  owner: ExecutionHostId,
  request: AgentLaunchRouteArgs
): Promise<void> | null {
  const host = parseExecutionHostId(owner)
  if (
    host?.kind === 'runtime' &&
    runtimeHostContactForEntry(readRuntimeHostStatusEntry(host.environmentId)).verdict !== 'live'
  ) {
    return null
  }
  return awaitStructuredRouteHostAnswer(useAppStore.getState(), request, HOST_ANSWER_WAIT_MS)
}

/** Share history-row resume eligibility across Session History and tab-menu actions. */
export function resolveAiVaultHistoryRowResume(
  args: Parameters<typeof resolveAiVaultHistorySessionResumeState>[0] & {
    targetState: AiVaultSessionResumeTargetState
    settings: AgentSessionStructuredFeasibilityRequest['settings']
  }
): { resumeState: AiVaultSessionResumeState; resumeInChat: AiVaultResumeInChatEligibility } {
  const { settings, ...resumeArgs } = args
  const resumeState = resolveAiVaultHistorySessionResumeState(resumeArgs)
  return {
    resumeState,
    resumeInChat: resolveAiVaultSessionResumeInChatForWorkspace({
      session: args.session,
      resumeState,
      activeWorkspaceId: args.activeWorktreeId,
      targetState: args.targetState,
      settings
    })
  }
}
