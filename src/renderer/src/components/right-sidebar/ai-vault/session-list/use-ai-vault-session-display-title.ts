import type { AppState } from '@/store/types'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { isAgentSessionConversationName } from '#shared/agent-session/conversation-naming/agent-session-conversation-name'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredChatShownName } from '@/runtime/native-chat/naming/structured-chat-shown-name'
import { structuredChatDisplayName } from '#shared/agent-session/view/structured-chat-row-name'
import { useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getSavedTerminalSessionName,
  terminalSessionNameEntries,
  subscribeTerminalSessionNames
} from '@/lib/agent-session/history/session-names/terminal-session-names'
import { structuredChatTabBySessionId } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { useBotGroups } from '@/lib/bot-group-list'
import { botGroupRoomOfRow } from '@/lib/bot-group-room-history'
import { useStructuredChatNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'

function chatLabel(session: AiVaultSession, tabs: AppState['unifiedTabsByWorktree']) {
  const owner = session.structuredSession
  const tab = owner
    ? structuredChatTabBySessionId(tabs, owner.workspaceId, owner.sessionId)
    : undefined
  return tab?.agentSessionAgent === session.agent &&
    (tab.executionHostId ?? 'local') === session.executionHostId
    ? tab.customLabel
    : undefined
}

function terminalTitle(
  state: AppState,
  session: AiVaultSession,
  pane?: AiVaultOriginalPaneTarget | null
) {
  // A pane with an unknown host must not name the row.
  return pane &&
    getKnownExecutionHostIdForWorktree(state, pane.worktreeId) === session.executionHostId
    ? state.tabsByWorktree[pane.worktreeId]
        ?.find((tab) => tab.id === pane.tabId)
        ?.customTitle?.trim()
    : undefined
}

/** Terminal rows show their open tab's rename, else the name the tab had when it closed; native rows use live saved names, falling back to authoritative host titles across closed tabs and restarts. */
export function useAiVaultSessionDisplayTitle(
  session: AiVaultSession,
  originalPane?: AiVaultOriginalPaneTarget | null
): { title: string; forked: boolean } {
  const owner = session.structuredSession
  const customLabel = useAppStoreKey('unifiedTabsByWorktree', (tabs) => chatLabel(session, tabs))
  const terminalTabTitle = useAppStore((state) =>
    owner ? undefined : terminalTitle(state, session, originalPane)
  )
  const savedTerminalName = useSyncExternalStore(
    subscribeTerminalSessionNames,
    () =>
      owner
        ? null
        : getSavedTerminalSessionName(session.executionHostId, session.agent, session.sessionId),
    () => null
  )
  const naming = useStructuredChatNaming(session.executionHostId, owner?.sessionId)
  const room = botGroupRoomOfRow(useBotGroups(owner !== undefined), session)
  if (room) {
    return { title: room.label, forked: false }
  }
  return owner
    ? {
        title: structuredChatDisplayName(
          customLabel,
          naming.name,
          session.title,
          naming.userNamed ? 'user' : undefined
        ),
        forked: naming.forkSourceId !== null
      }
    : { title: terminalTabTitle || savedTerminalName || session.title, forked: false }
}

/** Observe names once per host, including rows outside the virtual list. Only name sorting
 * needs these subscriptions. The pane lookup changes with the tab and workspace snapshots. */
export function useAiVaultSortName(
  enabled: boolean,
  sessions: readonly AiVaultSession[],
  paneOf: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
) {
  const groups = useBotGroups(enabled)
  const feeds = useMemo(() => {
    const result = new Map<string, StructuredAgentSessionStatusFeedOwner>()
    if (enabled) {
      for (const { structuredSession, executionHostId } of sessions) {
        if (!structuredSession || result.has(executionHostId)) {
          continue
        }
        const target = structuredAgentSessionTargetForHost(executionHostId)
        if (target) {
          result.set(executionHostId, getStructuredAgentSessionStatusFeed(target))
        }
      }
    }
    return result
  }, [enabled, sessions])
  const subscribe = useMemo(
    () => (notify: () => void) => {
      const stops = [...feeds.values()].flatMap((feed) => [feed.subscribe(notify), feed.activate()])
      return () => stops.forEach((stop) => stop())
    },
    [feeds]
  )
  const revision = useAppViewExternalStore(subscribe, () =>
    [...feeds.values()].map((feed) => feed.getNamingRevision()).join(',')
  )
  const saved = useAppViewExternalStore(
    enabled ? subscribeTerminalSessionNames : subscribeToNothing,
    () => (enabled ? terminalSessionNameEntries() : null)
  )

  // The host feeds update in place. Give the sort a new snapshot on either kind of rename.
  const names = useMemo(() => ({ feeds, revision, saved }), [feeds, revision, saved])
  return useMemo(() => {
    if (!enabled) {
      return undefined
    }
    return (session: AiVaultSession) => {
      const state = useAppStore.getState()
      const owner = session.structuredSession
      if (!owner) {
        return (
          terminalTitle(state, session, paneOf(session)) ||
          getSavedTerminalSessionName(session.executionHostId, session.agent, session.sessionId) ||
          session.title
        )
      }
      const room = botGroupRoomOfRow(groups, session)
      if (room) {
        return room.label
      }
      const feed = names.feeds.get(session.executionHostId)
      const name = feed && structuredChatShownName(feed, owner.sessionId)
      const userNamed =
        feed?.getNamingSnapshot().get(owner.sessionId)?.conversationNameSource === 'user'
      return structuredChatDisplayName(
        chatLabel(session, state.unifiedTabsByWorktree),
        isAgentSessionConversationName(name) ? name : null,
        session.title,
        userNamed ? 'user' : undefined
      )
    }
  }, [enabled, groups, names, paneOf])
}
