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
  executionHostId: ExecutionHostId
  /** The host predates chat resume: show the action disabled and ask for an update. */
  hostUpdateRequired?: true
}

const ANTIGRAVITY_CALLBACK_SETTLE_MS = 450
const settlingPanes = new Set<string>()

const settlingPaneKey = (source: CliChatResumeSource) =>
  `${source.executionHostId}\0${source.paneKey}`

export function isCliChatResumePaneSettling(source: CliChatResumeSource): boolean {
  return settlingPanes.has(settlingPaneKey(source))
}

export function isCliChatResumeSourceCurrent(source: CliChatResumeSource): boolean {
  const current = resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), {
    tab: { id: source.tabId, worktreeId: source.workspaceId },
    paneKey: source.paneKey
  })
  return (
    !!current &&
    current.executionHostId === source.executionHostId &&
    current.providerSessionId === source.providerSessionId &&
    CLI_CONVERSATION_ADOPTING_AGENTS[current.agent] ===
      CLI_CONVERSATION_ADOPTING_AGENTS[source.agent]
  )
}

/** Allow an in-flight throttled agy title/statusLine callback to land after /resume; resolves early
 *  once the pane reports a different conversation. */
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
    const readCurrent = () =>
      resolveCliChatResumeSource(useAppStore.getState(), readRuntimeStatuses(), {
        tab: { id: source.tabId, worktreeId: source.workspaceId },
        paneKey: source.paneKey
      })
    const matches = (current: CliChatResumeSource | null): current is CliChatResumeSource =>
      current?.agent === source.agent && current.executionHostId === source.executionHostId

    const immediate = readCurrent()
    if (!matches(immediate)) {
      return null
    }
    if (immediate.providerSessionId !== source.providerSessionId) {
      return immediate
    }
    return await new Promise<CliChatResumeSource | null>((resolve) => {
      let settled = false
      const finish = (value: CliChatResumeSource | null) => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        stop()
        resolve(value)
      }
      const stop = useAppStore.subscribe(() => {
        const next = readCurrent()
        if (!matches(next)) {
          finish(null)
        } else if (next.providerSessionId !== source.providerSessionId) {
          finish(next)
        }
      })
      const timer = setTimeout(() => {
        const latest = readCurrent()
        finish(matches(latest) ? latest : null)
      }, maxWaitMs)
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
  return {
    tabId: conversation.tabId,
    workspaceId: conversation.worktreeId,
    paneKey: conversation.paneKey,
    agent: conversation.agent,
    providerSessionId: conversation.providerSession.id,
    executionHostId: conversation.executionHostId,
    ...(offer === 'host-update-required' ? { hostUpdateRequired: true as const } : {})
  }
}
