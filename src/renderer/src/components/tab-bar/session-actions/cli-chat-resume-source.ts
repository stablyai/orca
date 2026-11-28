import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

import {
  collectAgentPaneConversations,
  resolvePaneLastAgentConversation
} from '../../../lib/agent-session/identity/pane-agent-conversations'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  adoptsCliConversations,
  type CliConversationRowAgent
} from '../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { resolvePaneResumeInNewChatOffer } from './tab-session-history-switch'
import { cliChatResumeSourceIsBusy } from '../../../../../shared/agent-session/view/agent-handoff-activity'

export type CliChatResumeSource = {
  tabId: string
  workspaceId: string
  paneKey: string
  agent: CliConversationRowAgent
  providerSessionId: string
  executionHostId: ExecutionHostId
  /** The agent is mid-turn: switching now would stop it before reasoning reaches the transcript. */
  busy?: boolean
  /** The host predates chat resume: show the action disabled and ask for an update. */
  hostUpdateRequired?: true
}

export function resolveCliChatResumeSource(
  state: AppState,
  statuses: RuntimeStatuses,
  args: { tab: { id: string; worktreeId: string }; paneKey?: string }
): CliChatResumeSource | null {
  const conversation = args.paneKey
    ? resolvePaneLastAgentConversation(
        state,
        { worktreeId: args.tab.worktreeId, paneKey: args.paneKey },
        adoptsCliConversations
      )
    : collectAgentPaneConversations(state, adoptsCliConversations, {
        runningAgentsOnly: true,
        includeLastReported: true,
        tab: { worktreeId: args.tab.worktreeId, tabId: args.tab.id }
      }).find((candidate) => candidate.tabId === args.tab.id)
  const offer = conversation
    ? resolvePaneResumeInNewChatOffer(state, statuses, {
        worktreeId: conversation.worktreeId,
        paneKey: conversation.paneKey
      })
    : null
  if (
    !conversation ||
    conversation.tabId !== args.tab.id ||
    conversation.worktreeId !== args.tab.worktreeId ||
    !offer
  ) {
    return null
  }
  return {
    tabId: conversation.tabId,
    workspaceId: conversation.worktreeId,
    paneKey: conversation.paneKey,
    agent: conversation.agent,
    providerSessionId: conversation.providerSession.id,
    executionHostId: conversation.executionHostId,
    busy: cliChatResumeSourceIsBusy(state.agentStatusByPaneKey, conversation.paneKey),
    ...(offer === 'host-update-required' ? { hostUpdateRequired: true as const } : {})
  }
}
