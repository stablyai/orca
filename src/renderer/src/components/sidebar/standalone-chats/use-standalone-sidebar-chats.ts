import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useShallow } from '@/store/shallow'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import { useAppStoreFields, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import { STANDALONE_CHATS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '#shared/workspace-view/workspace-creator-visibility'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '#shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { useStandaloneSavedThreads } from './standalone-saved-threads'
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
  'groupsByWorktree',
  'activeGroupIdByWorktree',
  'recentlyClosedChatTabsByWorktree',
  'agentStatusByPaneKey',
  'acknowledgedAgentsByPaneKey',
  'runtimeAgentOrchestrationByPaneKey',
  'visibleWorkspaceHostIds',
  'workspaceHostScope',
  'hidePoppedOutWorkspaces',
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'activeTabId'
] as const

const EMPTY_ENVIRONMENTS: AppState['runtimeEnvironments'] = []
const identity = <T>(value: T): T => value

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
  const savedThreadsByWorkspaceHost = useStandaloneSavedThreads()
  const windowOwnership = useWindowOwnershipIndex()
  const thisWindowKey = currentWindowKey()
  const allowsHidePoppedOut = canHidePoppedOut({ effectiveWindowKey: thisWindowKey })
  const hideWorkspacesFromOtherDevices = useAppStoreKey('hideWorkspacesFromOtherDevices') === true
  const runtimeEnvironments = useAppStoreKeyWhen(
    hideWorkspacesFromOtherDevices,
    'runtimeEnvironments',
    identity,
    EMPTY_ENVIRONMENTS
  )
  const selectPairedDeviceIds = useCallback(
    (statuses: RuntimeStatuses) =>
      hideWorkspacesFromOtherDevices
        ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, statuses)
        : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    [hideWorkspacesFromOtherDevices, runtimeEnvironments]
  )
  const pairedDeviceIdsByEnvironment = useRuntimeStatusesViewSelector(
    useShallow(selectPairedDeviceIds)
  )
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
        groupsByWorktree: state.groupsByWorktree,
        activeGroupIdByWorktree: state.activeGroupIdByWorktree,
        savedThreadsByWorkspaceHost,
        recentlyClosedChatTabsByWorktree: state.recentlyClosedChatTabsByWorktree,
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        acknowledgedAgentsByPaneKey: state.acknowledgedAgentsByPaneKey,
        runtimeAgentOrchestrationByPaneKey: state.runtimeAgentOrchestrationByPaneKey,
        botHomeIdentities,
        visibleHostIds,
        hidePoppedOutWorkspaces: state.hidePoppedOutWorkspaces === true && allowsHidePoppedOut,
        windowOwnership,
        thisWindowKey,
        hideWorkspacesFromOtherDevices,
        pairedDeviceIdsByEnvironment,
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
      allowsHidePoppedOut,
      botHomeIdentities,
      chatNamesBySessionId,
      hideWorkspacesFromOtherDevices,
      pairedDeviceIdsByEnvironment,
      relayedWslCopies,
      savedThreadsByWorkspaceHost,
      selectStablePartition,
      thisWindowKey,
      untitledLabel,
      windowOwnership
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
