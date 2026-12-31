import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import { STANDALONE_CHATS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '#shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  createStandaloneSidebarChatsSelector,
  type StandaloneSidebarChatsPartition
} from './standalone-sidebar-chats'
import {
  useStandaloneChatActions,
  type StandaloneSidebarChatActions
} from './use-standalone-chat-actions'

const STANDALONE_STORE_KEYS = [
  'folderWorkspaces',
  'unifiedTabsByWorktree',
  'agentStatusByPaneKey',
  'acknowledgedAgentsByPaneKey',
  'runtimeAgentOrchestrationByPaneKey',
  'visibleWorkspaceHostIds',
  'workspaceHostScope',
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'activeTabId'
] as const

type StandaloneStoreSlice = Pick<AppState, (typeof STANDALONE_STORE_KEYS)[number]>

function useStandaloneRevealListener(
  activeKey: string | null,
  listRef: React.RefObject<HTMLDivElement | null>
): void {
  useEffect(() => {
    if (!activeKey) {
      return
    }
    const handleReveal = (): void => {
      if (useAppStore.getState().collapsedGroups.has(STANDALONE_CHATS_GROUP_KEY)) {
        appStoreActions.toggleCollapsedGroup(STANDALONE_CHATS_GROUP_KEY)
      }
      requestAnimationFrame(() => {
        const container = listRef.current
        if (!container) {
          return
        }
        for (const element of container.querySelectorAll<HTMLElement>(
          '[data-standalone-chat-key]'
        )) {
          if (element.dataset.standaloneChatKey === activeKey) {
            element.scrollIntoView({ block: 'nearest' })
            break
          }
        }
      })
    }
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, handleReveal)
    return () =>
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, handleReveal)
  }, [activeKey, listRef])
}

export function useStandaloneSidebarChats({
  collapsed,
  toggleCollapsed,
  onOpenChat,
  listRef
}: {
  collapsed: boolean
  toggleCollapsed: () => void
  onOpenChat: () => void
  listRef: React.RefObject<HTMLDivElement | null>
}): StandaloneSidebarChatsPartition & {
  readonly actions: StandaloneSidebarChatActions
  readonly spansMultipleHosts: boolean
} {
  const t = useTranslate()
  const bots = useBots()
  const botGroups = useBotGroups()
  const relayedWslCopies = useRelayedWslCopies()
  const structuredChatNames = useStructuredChatTabNames()
  const untitledLabel = t('sidebar.standaloneChats.untitled', 'New chat')

  const botHomeIdentities = useMemo(() => {
    const identities = new Set<string>()
    for (const bot of bots) {
      identities.add(
        composeWorktreeHostIdentity(bot.hostId, folderWorkspaceKey(bot.folderWorkspaceId))
      )
    }
    for (const group of botGroups) {
      identities.add(
        composeWorktreeHostIdentity(group.hostId, folderWorkspaceKey(group.folderWorkspaceId))
      )
    }
    return identities
  }, [bots, botGroups])

  const chatNamesBySessionId = useMemo(() => {
    const names = new Map<string, string>()
    for (const info of structuredChatNames.values()) {
      const savedName = info.savedName?.trim()
      if (savedName) {
        names.set(info.sessionId, savedName)
      }
    }
    return names
  }, [structuredChatNames])

  const [selectStablePartition] = useState(createStandaloneSidebarChatsSelector)
  const selectPartition = useCallback(
    (state: StandaloneStoreSlice): StandaloneSidebarChatsPartition => {
      const visibleHostIds = getVisibleSidebarHostIdSet(
        state.visibleWorkspaceHostIds,
        state.workspaceHostScope
      )
      return selectStablePartition({
        folders: selectFolderWorkspaces(state),
        unifiedTabsByWorktree: state.unifiedTabsByWorktree,
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        acknowledgedAgentsByPaneKey: state.acknowledgedAgentsByPaneKey,
        runtimeAgentOrchestrationByPaneKey: state.runtimeAgentOrchestrationByPaneKey,
        botHomeIdentities,
        visibleHostIds,
        relayedWslCopies,
        chatNamesBySessionId,
        activeWorkspaceKey: getActiveSidebarWorkspaceId(
          state.activeWorkspaceKey,
          state.activeWorktreeId
        ),
        activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
        activeTabId: state.activeTabId,
        untitledLabel
      })
    },
    [
      botHomeIdentities,
      chatNamesBySessionId,
      relayedWslCopies,
      selectStablePartition,
      untitledLabel
    ]
  )

  const partition = useAppStoreFields(STANDALONE_STORE_KEYS, selectPartition)
  const spansMultipleHosts = useMemo(() => {
    const hosts = new Set<ExecutionHostId>()
    for (const chat of partition.chats) {
      hosts.add(chat.hostId)
    }
    for (const chat of partition.archivedChats) {
      hosts.add(chat.hostId)
    }
    return hosts.size > 1
  }, [partition.chats, partition.archivedChats])

  const activeKey = partition.chats.find((chat) => chat.isActive)?.key ?? null
  useStandaloneRevealListener(activeKey, listRef)

  const actions = useStandaloneChatActions({ collapsed, toggleCollapsed, onOpenChat })
  return { ...partition, actions, spansMultipleHosts }
}
