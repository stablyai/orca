// Incremental open-chat workspace index for bot usage-limit holds.
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentSessionConversationKeys } from '../../runtime/agent-session/records/agent-session-conversation-key-index'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'

export type OpenChatIndexStore = Pick<
  StructuredAgentSessionHost['deps']['store'],
  | 'getRecord'
  | 'listVisibleSessionIds'
  | 'listBackgroundSessionIds'
  | 'isSessionTabVisible'
  | 'isSessionInBackground'
  | 'listWorkspaceSessions'
> & {
  conversationsKeyedBy?: StructuredAgentSessionHost['deps']['store']['conversationsKeyedBy']
  workspaceChatStatus?: StructuredAgentSessionHost['deps']['store']['workspaceChatStatus']
  onRecordsChanged?: StructuredAgentSessionHost['deps']['store']['onRecordsChanged']
}

/** Module-level key function so AgentSessionConversationKeyIndexes keeps one store-lifetime incremental index. */
const localWorkspaceConversationKeys: AgentSessionConversationKeys = (inputs) =>
  inputs.location.executionHostId === LOCAL_EXECUTION_HOST_ID ? [inputs.location.workspaceId] : []

export type OpenWorkspaceChatIndex = {
  collectOpenSessionIds: (
    recordStore: OpenChatIndexStore,
    worktreeId: string,
    target: Set<string>
  ) => 'ok' | 'unverified'
  dispose: () => void
}

/**
 * Resolves open/background local chats for a worktree across all WSL distros in O(workspace chats)
 * via `conversationsKeyedBy`, with an O(changed)-per-event incremental `onRecordsChanged` fallback.
 */
export function createOpenWorkspaceChatIndex(signal?: AbortSignal): OpenWorkspaceChatIndex {
  let openByWorkspace: Map<string, Set<string>> | null = null
  let workspaceBySession: Map<string, string | null> | null = null
  const pendingChangedIds = new Set<string>()
  let pendingTabsReconcile = false
  let subscribedStore: OpenChatIndexStore | null = null
  let unsubscribeStore: (() => void) | null = null
  let disposed = false

  const clearSubscription = (): void => {
    unsubscribeStore?.()
    unsubscribeStore = null
    subscribedStore = null
    openByWorkspace = null
    workspaceBySession = null
    pendingChangedIds.clear()
    pendingTabsReconcile = false
  }

  const dispose = (): void => {
    disposed = true
    signal?.removeEventListener('abort', dispose)
    clearSubscription()
  }

  if (signal) {
    if (signal.aborted) {
      disposed = true
    } else {
      signal.addEventListener('abort', dispose, { once: true })
    }
  }

  const removeIndexedSession = (sessionId: string): void => {
    if (!openByWorkspace || !workspaceBySession) {
      return
    }
    const previousWorkspace = workspaceBySession.get(sessionId)
    if (previousWorkspace) {
      const bucket = openByWorkspace.get(previousWorkspace)
      bucket?.delete(sessionId)
      if (bucket && bucket.size === 0) {
        openByWorkspace.delete(previousWorkspace)
      }
    }
    workspaceBySession.delete(sessionId)
  }

  const upsertIndexedSession = (
    byWorkspace: Map<string, Set<string>>,
    bySession: Map<string, string | null>,
    recordStore: OpenChatIndexStore,
    sessionId: string
  ): void => {
    const record = recordStore.getRecord(sessionId)
    const workspaceId =
      record && record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
        ? record.location.workspaceId
        : null
    bySession.set(sessionId, workspaceId)
    if (workspaceId !== null) {
      const bucket = byWorkspace.get(workspaceId)
      if (bucket) {
        bucket.add(sessionId)
      } else {
        byWorkspace.set(workspaceId, new Set([sessionId]))
      }
    }
  }

  const ensureStoreSubscription = (recordStore: OpenChatIndexStore): boolean => {
    if (recordStore === subscribedStore) {
      return unsubscribeStore !== null
    }
    clearSubscription()
    subscribedStore = recordStore
    if (!disposed && typeof recordStore.onRecordsChanged === 'function') {
      unsubscribeStore = recordStore.onRecordsChanged((sessionIds, tabsChanged) => {
        if (!openByWorkspace || !workspaceBySession) {
          return
        }
        for (const id of sessionIds) {
          pendingChangedIds.add(id)
        }
        if (tabsChanged && sessionIds.length === 0) {
          pendingTabsReconcile = true
        }
      })
      return true
    }
    return false
  }

  const readFallbackOpenIds = (
    recordStore: OpenChatIndexStore,
    worktreeId: string
  ): Iterable<string> => {
    if (ensureStoreSubscription(recordStore)) {
      if (!openByWorkspace || !workspaceBySession) {
        const nextByWorkspace = new Map<string, Set<string>>()
        const nextBySession = new Map<string, string | null>()
        for (const sessionId of openUsageLimitChats(recordStore)) {
          upsertIndexedSession(nextByWorkspace, nextBySession, recordStore, sessionId)
        }
        pendingChangedIds.clear()
        pendingTabsReconcile = false
        openByWorkspace = nextByWorkspace
        workspaceBySession = nextBySession
      } else {
        for (const sessionId of pendingChangedIds) {
          removeIndexedSession(sessionId)
          if (isUsageLimitChatOpen(recordStore, sessionId)) {
            upsertIndexedSession(openByWorkspace, workspaceBySession, recordStore, sessionId)
          }
          pendingChangedIds.delete(sessionId)
        }
        if (pendingTabsReconcile) {
          const liveOpen = new Set(openUsageLimitChats(recordStore))
          for (const sessionId of workspaceBySession.keys()) {
            if (!liveOpen.has(sessionId)) {
              removeIndexedSession(sessionId)
            }
          }
          for (const sessionId of liveOpen) {
            if (!workspaceBySession.has(sessionId)) {
              upsertIndexedSession(openByWorkspace, workspaceBySession, recordStore, sessionId)
            }
          }
          pendingTabsReconcile = false
        }
      }
      return openByWorkspace.get(worktreeId) ?? []
    }
    const matched: string[] = []
    for (const sessionId of openUsageLimitChats(recordStore)) {
      const record = recordStore.getRecord(sessionId)
      if (
        record &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.workspaceId === worktreeId
      ) {
        matched.push(sessionId)
      }
    }
    return matched
  }

  return {
    dispose,
    collectOpenSessionIds: (recordStore, worktreeId, target) => {
      if (typeof recordStore.conversationsKeyedBy === 'function') {
        for (const conversation of recordStore.conversationsKeyedBy(
          localWorkspaceConversationKeys,
          worktreeId
        )) {
          const status = recordStore.workspaceChatStatus?.(conversation.sessionId, 'retain')
          if (status === 'absent') {
            continue
          }
          if (status === 'unreadable') {
            return 'unverified'
          }
          if (isUsageLimitChatOpen(recordStore, conversation.sessionId)) {
            target.add(conversation.sessionId)
          }
        }
        return 'ok'
      }
      for (const sessionId of readFallbackOpenIds(recordStore, worktreeId)) {
        target.add(sessionId)
      }
      return 'ok'
    }
  }
}
