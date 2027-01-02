import { useAppStore } from '@/store'
import { defaultDeps } from '@/lib/agent-session/open/open-existing-structured-session'
import { structuredSessionOpenFeedback } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { navigateInActiveChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import { isChatTabDrawnByThisWindow } from '@/lib/workspace/ownership/chat-tab-window'
import {
  executionHostIdForStructuredTarget,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { questionHomeOwned } from './bot-question-destination'

export function questionSessionOpenDeps(hostId: ExecutionHostId, signal?: AbortSignal) {
  const base = sessionOpenDeps(signal) ?? { ...defaultDeps, ...structuredSessionOpenFeedback }
  return {
    ...base,
    respectTabId: true,
    tabs: (
      target: { sessionId: string; worktreeId: string },
      owner: Parameters<typeof defaultDeps.tabs>[1]
    ) => {
      if (executionHostIdForStructuredTarget(owner) !== hostId) {
        return []
      }
      const state = useAppStore.getState()
      return (state.unifiedTabsByWorktree[target.worktreeId] ?? [])
        .filter(
          (tab) =>
            tab.worktreeId === target.worktreeId &&
            tab.contentType === 'agent-session' &&
            tab.entityId === target.sessionId &&
            !!(tab.executionHostId || getKnownExecutionHostIdForWorktree(state, tab.worktreeId)) &&
            structuredAgentSessionOwnerForTab(state, tab) === hostId &&
            isChatTabDrawnByThisWindow(target.worktreeId, tab.id, hostId)
        )
        .map((tab) => ({ id: tab.id, sessionId: tab.entityId, agent: tab.agentSessionAgent }))
    },
    activate: (args: Parameters<typeof defaultDeps.activate>[0]) =>
      !!args.tabId &&
      !!args.target &&
      executionHostIdForStructuredTarget(args.target) === hostId &&
      isChatTabDrawnByThisWindow(args.worktreeId, args.tabId, hostId) &&
      // Its own switch to another pane is not the user moving on.
      navigateInActiveChatOpen(() => base.activate(args)),
    reveal: (target: Parameters<typeof defaultDeps.reveal>[0]) =>
      target.target &&
      executionHostIdForStructuredTarget(target.target) === hostId &&
      questionHomeOwned(useAppStore.getState(), target.worktreeId, hostId, target.sessionId)
        ? base.reveal(target)
        : Promise.resolve({ reason: 'unreachable' as const, beforeEffects: true })
  }
}
