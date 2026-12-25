import { useEffect } from 'react'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { botHostTarget } from '@/lib/bot-hosts'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { findBotByWorkspace } from '@/components/bots/workspaces/bot-workspace'
import {
  currentWindowKey,
  ownerWindowKeyOfAgentSession
} from '@/lib/workspace/ownership/window-ownership-client'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { getStructuredAgentSessionTurnCompletionFeed } from '@/runtime/native-chat/status/structured-agent-session-turn-completion-feed'
import { useAppStore } from '@/store'
import {
  structuredTabsShowingConversation,
  type StructuredTab
} from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import {
  dispatchStructuredPromptAttention,
  dispatchStructuredTurnCompletionAttention
} from './structured-attention-dispatch'

function watchSharedBotTablessHost(environmentId: string): () => void {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const target = botHostTarget(hostId)
  const feed = getStructuredAgentSessionTurnCompletionFeed(target)
  const stopFeed = feed.activate()
  const stopSub = feed.subscribe((edge) => {
    const { sessionId, scope } = edge.type === 'prompt' ? edge.prompt : edge.completion
    const worktreeId = scope.workspaceId
    const { unifiedTabsByWorktree } = useAppStore.getState()
    if (
      !structuredTabsShowingConversation(unifiedTabsByWorktree, chatPaneKey(sessionId)).next().done
    ) {
      return
    }
    if (ownerWindowKeyOfAgentSession(worktreeId, sessionId, hostId) !== currentWindowKey()) {
      return
    }
    const id = structuredAgentSessionTabId(sessionId)
    const agent =
      getStructuredAgentSessionStatusFeed(target).getSnapshot().get(sessionId)?.agent ??
      findBotByWorkspace(readBots(), worktreeId, hostId)?.agent
    const standIn: StructuredTab = {
      id,
      entityId: sessionId,
      groupId: id,
      worktreeId,
      executionHostId: hostId,
      contentType: 'agent-session',
      ...(agent ? { agentSessionAgent: agent } : {}),
      label: '',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
    if (edge.type === 'prompt') {
      dispatchStructuredPromptAttention(standIn, edge.prompt, target, undefined, { standIn: true })
    } else {
      dispatchStructuredTurnCompletionAttention(standIn, edge.completion, target, { standIn: true })
    }
  })
  return () => {
    stopSub()
    stopFeed()
  }
}

/** Keeps one filtered completion stream per live shared host so tabless teammate chats also alert. */
export function useSharedBotTablessAttention(): void {
  const sharedHosts = useSharedBotHosts()
  const liveKey = sharedHosts
    .filter((host) => host.link === 'live')
    .map((host) => host.environmentId)
    .join('\u0000')
  useEffect(() => {
    const stops = liveKey ? liveKey.split('\u0000').map(watchSharedBotTablessHost) : []
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [liveKey])
}
