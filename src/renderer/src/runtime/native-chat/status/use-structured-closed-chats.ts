// The closed chats a workspace's host lists, read from that host's status feed.
import { useCallback } from 'react'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import type { AgentSessionClosedChat } from '../../../../../shared/agent-session/agent-session-wire'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { structuredAgentSessionTargetForHost } from '../session-ownership/structured-agent-session-owner'
import { NO_CLOSED_CHATS } from './structured-agent-session-closed-chat-index'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from './structured-agent-session-status-feed'

const noSubscription = (): (() => void) => () => {}

/** Null for a host with no runtime to ask, such as a plain SSH one. An unstamped card is local. */
function closedChatFeed(
  executionHostId: ExecutionHostId | undefined
): StructuredAgentSessionStatusFeedOwner | null {
  const target = structuredAgentSessionTargetForHost(executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  return target ? getStructuredAgentSessionStatusFeed(target) : null
}

/** Ordered by creation. Following the host is the sidebar list's job, not this reader's. */
export function useStructuredClosedChats(
  executionHostId: ExecutionHostId | undefined,
  workspaceId: string
): readonly AgentSessionClosedChat[] {
  const feed = closedChatFeed(executionHostId)
  const subscribe = useCallback(
    (listener: () => void) =>
      feed ? feed.subscribeClosedChats(workspaceId, listener) : noSubscription(),
    [feed, workspaceId]
  )
  const read = (): readonly AgentSessionClosedChat[] =>
    feed?.getClosedChats(workspaceId) ?? NO_CLOSED_CHATS
  return useAppViewExternalStore(subscribe, read, read)
}
