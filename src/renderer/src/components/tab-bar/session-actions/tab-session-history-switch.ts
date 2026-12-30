// Resolve tab conversations through Session History so both surfaces share switch eligibility.

import { useCallback, useSyncExternalStore } from 'react'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { Bot } from '#shared/bot-types'
import { ALL_EXECUTION_HOSTS_SCOPE } from '#shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

import {
  collectAgentPaneConversations,
  resolvePaneAgentConversation,
  resolvePaneLastAgentConversation
} from '../../../lib/agent-session/identity/pane-agent-conversations'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import {
  adoptsCliConversations,
  CLI_CONVERSATION_ADOPTING_AGENTS,
  cliConversationRowsShareAgent,
  hostSupportsCliConversationResume,
  type CliConversationRowAgent
} from '../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { agentForksConversations } from '../../../../../shared/agent-launch/startup/agent-resume-argv'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { workerDispatchHidesChatResume } from '@/lib/agent-session/resume/history/cli-chat-resume-worker-guard'
import { resolveAiVaultTargetWorkspacePath } from '@/lib/agent-session/resume/history/ai-vault-session-launch-target'
import type { AiVaultSessionListRequest } from '@/lib/agent-session/history/ai-vault-session-list-request'
import { resolveAiVaultPanelSessionListRequest } from '../../right-sidebar/ai-vault/scanning/ai-vault-panel-session-list-request'
import { resolveAiVaultHostScopeDefaults } from '../../right-sidebar/ai-vault/scope/ai-vault-host-scope'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { structuredAgentSessionLaunchFeasible } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { hostCapabilitiesFrom } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { workspaceKindForWorktreeId } from '../../../../../shared/agent-launch/contracts/workspace-launch-kind'

/** Find native chats by Orca session ID and terminal tabs by their provider conversation. */
export type TabSessionHistorySubject = {
  workspaceId: string
  /** The panel's own list request for this workspace, so both share one cached list. */
  request: AiVaultSessionListRequest
} & (
  | { kind: 'chat'; sessionId: string }
  | {
      kind: 'cli'
      agent: CliConversationRowAgent
      providerSessionId: string
    }
)

function statusFeedOf(hostScope: ExecutionHostScope | null) {
  const target = hostScope ? structuredAgentSessionTargetForHost(hostScope) : null
  return target ? getStructuredAgentSessionStatusFeed(target) : null
}

/** Qualify bot-home checks with the chat's host so matching folder ids on another host never collide. */
function isBotHomeOnHost(
  workspaceId: string,
  hostScope: ExecutionHostScope | null | undefined,
  bots?: readonly Bot[]
): boolean {
  const hostId = hostScope && hostScope !== ALL_EXECUTION_HOSTS_SCOPE ? hostScope : undefined
  if (bots !== undefined) {
    return findBotByWorkspace(bots, workspaceId, hostId) !== null
  }
  return readBotsEnabled() && findBotByWorkspace(readBots(), workspaceId, hostId) !== null
}

/** What this client can tell by itself, for a host too old to say. */
export function isKnownBotOrWorkerChat(
  workspaceId: string,
  sessionId: string,
  hostScope?: ExecutionHostScope | null
): boolean {
  const row = useAppStore.getState().agentStatusByPaneKey.get(chatPaneKey(sessionId))
  return row?.orchestration !== undefined || isBotHomeOnHost(workspaceId, hostScope)
}

/** Whether no terminal may have a copy of the chat: a bot's or worker's, or one whose status has not
 *  arrived to tell. */
export function chatRefusesTerminalCopy(
  hostScope: ExecutionHostScope | null,
  workspaceId: string,
  sessionId: string
): boolean {
  const status = statusFeedOf(hostScope)?.getSnapshot().get(sessionId)
  return (
    !status || (status.noTerminalCopy ?? isKnownBotOrWorkerChat(workspaceId, sessionId, hostScope))
  )
}

export function useChatRefusesTerminalCopy(
  hostScope: ExecutionHostScope | null,
  workspaceId: string,
  sessionId: string
): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      statusFeedOf(hostScope)?.subscribeSession(sessionId, listener) ?? (() => {}),
    [hostScope, sessionId]
  )
  return useSyncExternalStore(subscribe, () =>
    chatRefusesTerminalCopy(hostScope, workspaceId, sessionId)
  )
}

/** Skips lookups on hosts where the row's gate can never pass, so no remote scan runs for nothing. */
function canHostOfferTabSessionMove(hostScope: ExecutionHostScope): boolean {
  if (hostScope === LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  return parseExecutionHostId(hostScope)?.kind === 'runtime'
}

/** Null when the pane has nothing to move; `host-update-required` when its host predates chat resume. */
export type PaneResumeInNewChatOffer = 'available' | 'host-update-required' | null

/** The pane's known identity and launch route, without a History request. */
export function resolvePaneResumeInNewChatOffer(
  state: AppState,
  statuses: RuntimeStatuses,
  pane: { worktreeId: string; paneKey: string }
): PaneResumeInNewChatOffer {
  const conversation = resolvePaneLastAgentConversation(state, pane, adoptsCliConversations)
  if (
    !conversation ||
    // The row lookup behind this offer has no floating folder.
    isFloatingWorkspaceId(conversation.worktreeId) ||
    workerDispatchHidesChatResume(state, conversation)
  ) {
    return null
  }
  const hostScope = resolveAiVaultHostScopeDefaults(
    getAiVaultResumeWorkspaceExecutionHostId(state, conversation.worktreeId),
    conversation.worktreeId
  ).defaultExecutionHostScope
  // The row gate's launch-route half, so a project the chat route refuses (WSL, repair) hides it.
  if (
    !canHostOfferTabSessionMove(hostScope) ||
    !CLI_CONVERSATION_ADOPTING_AGENTS[conversation.agent].some((agent) =>
      structuredAgentSessionLaunchFeasible(state, {
        agent,
        workspace: {
          kind: workspaceKindForWorktreeId(conversation.worktreeId),
          worktreeId: conversation.worktreeId
        },
        settings: state.settings
      })
    )
  ) {
    return null
  }
  if (conversation.executionHostId === LOCAL_EXECUTION_HOST_ID) {
    return 'available'
  }
  // Older hosts' create schemas reject resumeFrom or lack the agent's importer; unverified capabilities offer nothing yet.
  const capabilities = hostCapabilitiesFrom(statuses, conversation.executionHostId)
  if (!capabilities) {
    return null
  }
  return hostSupportsCliConversationResume(conversation.agent, capabilities)
    ? 'available'
    : 'host-update-required'
}

export function canPaneOfferResumeInNewChat(
  state: AppState,
  statuses: RuntimeStatuses,
  pane: { worktreeId: string; paneKey: string }
): boolean {
  return resolvePaneResumeInNewChatOffer(state, statuses, pane) !== null
}

/** A native chat tab's session and the provider recorded when it was created. */
export type NativeChatTabSession = {
  sessionId: string
  agent: AgentType | undefined
}

export type NativeChatCliForkIdentity = {
  workspaceId: string
  sessionId: string
  executionHostScope: ExecutionHostScope
}

export function resolveNativeChatCliForkIdentity(
  state: AppState,
  args: {
    tab: Pick<TerminalTab, 'id' | 'worktreeId'>
    nativeChat: NativeChatTabSession
    bots?: readonly Bot[]
  }
): NativeChatCliForkIdentity | null {
  const { nativeChat, tab, bots } = args
  if (
    !nativeChat.agent ||
    !agentForksConversations(nativeChat.agent) ||
    !resolveAiVaultTargetWorkspacePath(state, tab.worktreeId)
  ) {
    return null
  }
  const executionHostScope = resolveAiVaultHostScopeDefaults(
    getAiVaultResumeWorkspaceExecutionHostId(state, tab.worktreeId),
    tab.worktreeId
  ).defaultExecutionHostScope
  if (
    !canHostOfferTabSessionMove(executionHostScope) ||
    isBotHomeOnHost(tab.worktreeId, executionHostScope, bots)
  ) {
    return null
  }
  return { workspaceId: tab.worktreeId, sessionId: nativeChat.sessionId, executionHostScope }
}

/** Resolves a chat's fork subject independently of status arrival so reactive callers can subscribe. */
export function resolveNativeChatCliForkSubject(
  state: AppState,
  args: {
    tab: Pick<TerminalTab, 'id' | 'worktreeId'>
    nativeChat: NativeChatTabSession
    bots?: readonly Bot[]
  }
): Extract<TabSessionHistorySubject, { kind: 'chat' }> | null {
  const identity = resolveNativeChatCliForkIdentity(state, args)
  return identity
    ? {
        kind: 'chat',
        workspaceId: identity.workspaceId,
        sessionId: identity.sessionId,
        request: resolveAiVaultPanelSessionListRequest(state, identity.workspaceId)
      }
    : null
}

export function resolveTabSessionHistorySubject(
  state: AppState,
  args: {
    tab: Pick<TerminalTab, 'id' | 'worktreeId'>
    /** Set only for a native chat tab. */
    nativeChat?: NativeChatTabSession
    /** Narrows a terminal tab to one pane's own conversation instead of the tab's best one. */
    paneKey?: string
  }
): TabSessionHistorySubject | null {
  const workspace = (workspaceId: string) => {
    if (!resolveAiVaultTargetWorkspacePath(state, workspaceId)) {
      return null
    }
    const request = resolveAiVaultPanelSessionListRequest(state, workspaceId)
    return canHostOfferTabSessionMove(request.executionHostScope) ? { workspaceId, request } : null
  }
  if (args.nativeChat) {
    // A chat tab's only move is opening a copy in its CLI.
    const subject = resolveNativeChatCliForkSubject(state, {
      tab: args.tab,
      nativeChat: args.nativeChat
    })
    return subject &&
      !chatRefusesTerminalCopy(
        subject.request.executionHostScope,
        subject.workspaceId,
        subject.sessionId
      )
      ? subject
      : null
  }
  // Match the title’s pane-conversation identity, but require a running agent before offering a move.
  const conversation = args.paneKey
    ? resolvePaneAgentConversation(
        state,
        { worktreeId: args.tab.worktreeId, paneKey: args.paneKey },
        adoptsCliConversations
      )
    : (collectAgentPaneConversations(state, adoptsCliConversations, {
        runningAgentsOnly: true,
        tab: { worktreeId: args.tab.worktreeId, tabId: args.tab.id }
      })[0] ?? null)
  const target = conversation ? workspace(conversation.worktreeId) : null
  return conversation && target
    ? {
        ...target,
        kind: 'cli',
        agent: conversation.agent,
        providerSessionId: conversation.providerSession.id
      }
    : null
}

export function findTabSessionHistoryRow(
  sessions: readonly AiVaultSession[],
  subject: TabSessionHistorySubject
): AiVaultSession | null {
  return (
    sessions.find((session) => {
      if (session.subagent) {
        return false
      }
      if (subject.kind === 'chat') {
        return session.structuredSession?.sessionId === subject.sessionId
      }
      // Match chat-owned rows so callers can reveal them; normalize OpenCode 1.x/2.x identity through the adoption rules.
      return (
        adoptsCliConversations(session.agent) &&
        cliConversationRowsShareAgent(session.agent, subject.agent) &&
        session.sessionId === subject.providerSessionId
      )
    }) ?? null
  )
}
