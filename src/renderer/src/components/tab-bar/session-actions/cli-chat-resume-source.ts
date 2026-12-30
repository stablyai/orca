import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { getLaunchConfigForEntry } from '@/store/slices/agent-status/launch-config/agent-status-launch-config'
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store/index'

import {
  collectAgentPaneConversations,
  resolvePaneLastAgentConversation
} from '../../../lib/agent-session/identity/pane-agent-conversations'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  adoptsCliConversations,
  CLI_CONVERSATION_ADOPTING_AGENTS,
  type CliConversationRowAgent
} from '../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { resolvePaneResumeInNewChatOffer } from './tab-session-history-switch'

export type CliChatResumeSource = {
  tabId: string
  workspaceId: string
  paneKey: string
  agent: CliConversationRowAgent
  providerSessionId: string
  agentCopy?: string
  executionHostId: ExecutionHostId
  /** The host predates chat resume: show the action disabled and ask for an update. */
  hostUpdateRequired?: true
}

const ANTIGRAVITY_CALLBACK_SETTLE_MS = 450
const settlingPanes = new Set<string>()
const settlingPaneKey = (s: CliChatResumeSource) => `${s.executionHostId}\0${s.paneKey}`
const readCurrentSource = (s: CliChatResumeSource) =>
  resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), {
    tab: { id: s.tabId, worktreeId: s.workspaceId },
    paneKey: s.paneKey
  })

export const isCliChatResumePaneSettling = (source: CliChatResumeSource): boolean =>
  settlingPanes.has(settlingPaneKey(source))

export function isCliChatResumeSourceCurrent(source: CliChatResumeSource): boolean {
  const current = readCurrentSource(source)
  return (
    !!current &&
    current.executionHostId === source.executionHostId &&
    current.providerSessionId === source.providerSessionId &&
    current.agentCopy === source.agentCopy &&
    CLI_CONVERSATION_ADOPTING_AGENTS[current.agent] ===
      CLI_CONVERSATION_ADOPTING_AGENTS[source.agent]
  )
}

/** Wait briefly for a throttled agy title/statusLine callback after /resume; resolves early on switch. */
export async function settleCliChatResumeSource(
  source: CliChatResumeSource,
  onSettlingChanged: () => void,
  maxWaitMs = ANTIGRAVITY_CALLBACK_SETTLE_MS
): Promise<CliChatResumeSource | null> {
  if (source.agent !== 'antigravity') {
    return source
  }
  const paneLock = settlingPaneKey(source)
  settlingPanes.add(paneLock)
  onSettlingChanged()
  try {
    const readMatched = () => {
      const c = readCurrentSource(source)
      return c?.agent === source.agent && c.executionHostId === source.executionHostId ? c : null
    }
    const immediate = readMatched()
    if (!immediate || immediate.providerSessionId !== source.providerSessionId) {
      return immediate
    }
    return await new Promise<CliChatResumeSource | null>((resolve) => {
      const finish = (value: CliChatResumeSource | null) => {
        clearTimeout(timer)
        stop()
        resolve(value)
      }
      const stop = useAppStore.subscribe(() => {
        const next = readMatched()
        if (!next || next.providerSessionId !== source.providerSessionId) {
          finish(next)
        }
      })
      const timer = setTimeout(() => finish(readMatched()), maxWaitMs)
    })
  } finally {
    settlingPanes.delete(paneLock)
  }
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
  const { agent, paneKey, providerSession } = conversation
  const live = state.agentStatusByPaneKey.get(paneKey)
  const saved = state.sleepingAgentSessionsByPaneKey[paneKey]
  const launch =
    live?.agentType === agent &&
    agentProviderSessionsEqual(agent, live.providerSession, providerSession)
      ? getLaunchConfigForEntry(state, live)
      : saved?.agent === agent &&
          agentProviderSessionsEqual(agent, saved.providerSession, providerSession)
        ? saved.launchConfig
        : undefined
  // The last reported conversation outlives the process and its launch and recovery records.
  const last = state.agentConversationsByPaneKey[paneKey]
  const agentCopy = launch
    ? launch.agentCopy
    : last?.agent === agent &&
        last.worktreeId === conversation.worktreeId &&
        last.executionHostId === conversation.executionHostId &&
        agentProviderSessionsEqual(agent, last.providerSession, providerSession)
      ? last.agentCopy
      : undefined
  return {
    ...(agentCopy ? { agentCopy } : {}),
    tabId: conversation.tabId,
    workspaceId: conversation.worktreeId,
    paneKey: conversation.paneKey,
    agent: conversation.agent,
    providerSessionId: conversation.providerSession.id,
    executionHostId: conversation.executionHostId,
    ...(offer === 'host-update-required' ? { hostUpdateRequired: true as const } : {})
  }
}
