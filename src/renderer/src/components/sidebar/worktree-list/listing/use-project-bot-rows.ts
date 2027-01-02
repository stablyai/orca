import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useBotHomeWorkspaces, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { chatTreeRead } from '@/components/bots/chat-tree/use-bot-chat-tree'
import { watchBotHostRead } from '@/components/bots/hosts/use-bot-host-read'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '#shared/bot-types'
import { orderBotChats, type BotChatTreeRead } from '#shared/bots/chat-tree/bot-chat-tree'
import { withViewerChatTabs } from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import { isProjectOwnedBot } from '#shared/bots/workspaces/project-bot'
import type { BotHomeOwner } from '#shared/bots/workspaces/bot-homes'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { selectSidebarCycleOrigin } from '../navigation/sidebar-keyboard-cycle-state'
import {
  clearRepresentedProjectBotKeys,
  publishRepresentedProjectBotKeys
} from './project-bot-representation'
import { attachProjectBotsToHeaders } from './project-bot-rows'
import type { RenderRow } from './render-row'

const EMPTY_GROUPS: readonly BotHomeOwner[] = []
const EMPTY_CHAT_TREES: ReadonlyMap<string, BotChatTreeRead> = new Map()
const EMPTY_FAILED_KEYS: ReadonlySet<string> = new Set()
const SUBCHAT_CLOCK_MS = 5 * 60_000

type ActiveFrontTab = { homeKey: string | null; chatId: string | null }
const EMPTY_ACTIVE_FRONT: ActiveFrontTab = { homeKey: null, chatId: null }

type ChatTreeSnapshot = {
  trees: ReadonlyMap<string, BotChatTreeRead>
  failedKeys: ReadonlySet<string>
}

const EMPTY_SNAPSHOT: ChatTreeSnapshot = {
  trees: EMPTY_CHAT_TREES,
  failedKeys: EMPTY_FAILED_KEYS
}

function createTurnAcksSelector(turnPanes: readonly string[]) {
  let values: number[] = []
  return ({
    acknowledgedAgentsByPaneKey: marks
  }: Readonly<Pick<AppState, 'acknowledgedAgentsByPaneKey'>>) => {
    if (values.length !== turnPanes.length) {
      values = turnPanes.map((paneKey) => marks[paneKey] ?? 0)
      return values
    }
    for (let i = 0; i < turnPanes.length; i += 1) {
      if (!Object.is(values[i], marks[turnPanes[i]] ?? 0)) {
        values = turnPanes.map((paneKey) => marks[paneKey] ?? 0)
        break
      }
    }
    return values
  }
}

function createSnapshotCache() {
  let lastId = ''
  let lastSnaps: readonly (BotChatTreeRead | null)[] = []
  let lastFailed: readonly boolean[] = []
  let lastResult: ChatTreeSnapshot = EMPTY_SNAPSHOT
  return (keys: readonly string[]): ChatTreeSnapshot => {
    if (keys.length === 0) {
      return EMPTY_SNAPSHOT
    }
    const id = keys.join('\u0001')
    const snaps = keys.map((key) => chatTreeRead.snapshot(key))
    const failed = keys.map(
      (key) => chatTreeRead.state(key) === 'failed' || chatTreeRead.refreshFailed(key)
    )
    if (
      id === lastId &&
      lastSnaps.length === snaps.length &&
      lastSnaps.every((snap, index) => Object.is(snap, snaps[index])) &&
      lastFailed.every((flag, index) => flag === failed[index])
    ) {
      return lastResult
    }
    const trees = new Map<string, BotChatTreeRead>()
    const failedKeys = new Set<string>()
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!
      const snap = snaps[index]
      if (snap) {
        trees.set(key, snap)
      }
      if (failed[index]) {
        failedKeys.add(key)
      }
    }
    lastId = id
    lastSnaps = snaps
    lastFailed = failed
    lastResult = {
      trees: trees.size > 0 ? trees : EMPTY_CHAT_TREES,
      failedKeys: failedKeys.size > 0 ? failedKeys : EMPTY_FAILED_KEYS
    }
    return lastResult
  }
}

function useProjectBotChatTrees(bots: readonly Bot[]): ChatTreeSnapshot {
  const [readCachedSnapshot] = useState(createSnapshotCache)
  const keys = useMemo(() => bots.map((bot) => botRefKey(bot)), [bots])

  const subscribe = useCallback(
    (listener: () => void) => {
      if (bots.length === 0) {
        return () => {}
      }
      const stops = bots.map((bot) =>
        chatTreeRead.subscribe({ hostId: bot.hostId, id: bot.id }, listener)
      )
      return () => {
        for (const stop of stops) {
          stop()
        }
      }
    },
    [bots]
  )

  const getSnapshot = useCallback(() => readCachedSnapshot(keys), [readCachedSnapshot, keys])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  // Re-read when any expanded Project Bot's open agent-session tabs change so closed tabs drop immediately.
  const openTabsKey = useAppStoreFields(['unifiedTabsByWorktree'], (state): string => {
    if (bots.length === 0) {
      return ''
    }
    const parts: string[] = []
    for (const bot of bots) {
      const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
      const tabs = state.unifiedTabsByWorktree[homeKey]
      if (!tabs || tabs.length === 0) {
        continue
      }
      const ids = tabs.flatMap((tab) =>
        tab.contentType === 'agent-session' && tab.entityId ? [tab.entityId] : []
      )
      if (ids.length > 0) {
        parts.push(`${botRefKey(bot)}:${ids.join(',')}`)
      }
    }
    return parts.join('|')
  })

  const lastTabsKeyRef = useRef(openTabsKey)
  useEffect(() => {
    if (bots.length === 0) {
      lastTabsKeyRef.current = openTabsKey
      return
    }
    const tabsChanged = lastTabsKeyRef.current !== openTabsKey
    lastTabsKeyRef.current = openTabsKey
    const stops: (() => void)[] = []
    for (const bot of bots) {
      const ref = { hostId: bot.hostId, id: bot.id }
      const key = botRefKey(ref)
      if (tabsChanged || !(chatTreeRead.landed(key) || chatTreeRead.reading(key))) {
        chatTreeRead.request(ref)
      }
      stops.push(watchBotHostRead(chatTreeRead, ref))
    }
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [bots, openTabsKey])

  // Apply client turnDone acks (unread) and local open-tab state for shared bots, matching `useBotChatTree`.
  const turnPanes = useMemo(() => {
    const panes: string[] = []
    for (const tree of snapshot.trees.values()) {
      for (const chat of tree.chats) {
        if (chat.turnDone) {
          panes.push(chat.turnDone.paneKey)
        }
      }
    }
    return panes
  }, [snapshot.trees])
  const selectAcks = useMemo(() => createTurnAcksSelector(turnPanes), [turnPanes])
  const acks = useAppStoreFields(['acknowledgedAgentsByPaneKey'], selectAcks)

  const sharedBots = useMemo(
    () => bots.filter((bot) => sharedBotHostOf(bot.hostId) !== null),
    [bots]
  )
  const sharedOpenTabsKey = useAppStoreFields(['unifiedTabsByWorktree'], (state): string => {
    if (sharedBots.length === 0) {
      return ''
    }
    return sharedBots
      .map((bot) => {
        const tabs = state.unifiedTabsByWorktree[folderWorkspaceKey(bot.folderWorkspaceId)]
        const ids = (tabs ?? []).flatMap((tab) =>
          tab.contentType === 'agent-session' && tab.entityId ? [tab.entityId] : []
        )
        return `${botRefKey(bot)}=${ids.join(',')}`
      })
      .join('\u0001')
  })

  const trees = useMemo(() => {
    if (snapshot.trees.size === 0) {
      return EMPTY_CHAT_TREES
    }
    const ackOf = new Map(turnPanes.map((paneKey, index) => [paneKey, acks[index] ?? 0]))
    const sharedTabsByBotKey = new Map<string, ReadonlySet<string>>()
    if (sharedOpenTabsKey) {
      for (const entry of sharedOpenTabsKey.split('\u0001')) {
        const sep = entry.indexOf('=')
        if (sep > 0) {
          const ids = entry.slice(sep + 1)
          sharedTabsByBotKey.set(entry.slice(0, sep), new Set(ids ? ids.split(',') : []))
        }
      }
    }
    const resolved = new Map<string, BotChatTreeRead>()
    for (const [key, tree] of snapshot.trees) {
      const sharedOpenIds = sharedTabsByBotKey.get(key)
      const withTabs = sharedOpenIds ? withViewerChatTabs(tree.chats, sharedOpenIds) : tree.chats
      const chats = orderBotChats(
        withTabs.map((chat) =>
          chat.turnDone
            ? {
                ...chat,
                unread: (ackOf.get(chat.turnDone.paneKey) ?? 0) < chat.turnDone.at
              }
            : chat
        )
      )
      resolved.set(key, { ...tree, chats })
    }
    return resolved
  }, [snapshot.trees, turnPanes, acks, sharedOpenTabsKey])

  return { trees, failedKeys: snapshot.failedKeys }
}

export function useProjectBotSidebarRows(args: {
  rows: readonly HostSectionRow[]
  groupBy: WorktreeGroupBy
  collapsedGroups: ReadonlySet<string>
  projects: readonly Project[]
  projectHostSetups: readonly ProjectHostSetup[]
}): RenderRow[] {
  const [owner] = useState(() => Symbol('project-bot-representation'))
  const botsEnabled = useBotsEnabled()
  const enabled = botsEnabled && args.groupBy === 'repo'
  const allBots = useBots(enabled, 'roster')
  const projectBots = useMemo(
    () => (enabled ? allBots.filter(isProjectOwnedBot) : []),
    [enabled, allBots]
  )
  const botHomes = useBotHomeWorkspaces(projectBots, EMPTY_GROUPS)
  const expandedBots = useMemo(() => {
    if (!enabled || projectBots.length === 0 || botHomes.length === 0) {
      return []
    }
    return attachProjectBotsToHeaders({
      rows: args.rows,
      groupBy: args.groupBy,
      collapsedGroups: args.collapsedGroups,
      projects: args.projects,
      projectHostSetups: args.projectHostSetups,
      projectBots,
      botHomes
    }).expandedBots
  }, [
    enabled,
    args.rows,
    args.groupBy,
    args.collapsedGroups,
    args.projects,
    args.projectHostSetups,
    projectBots,
    botHomes
  ])
  const hasExpandedBots = expandedBots.length > 0
  const { trees: chatTreesByBotKey, failedKeys: failedBotKeys } =
    useProjectBotChatTrees(expandedBots)
  const activeFront = useAppStoreFields(
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    useShallow((s): ActiveFrontTab => {
      if (!hasExpandedBots || s.activeView !== 'terminal') {
        return EMPTY_ACTIVE_FRONT
      }
      const activeKey = selectSidebarCycleOrigin(s)
      const homeKey = activeKey ? physicalWorkspaceOf(activeKey) : null
      const tab = homeKey ? selectFrontTab(s) : null
      return {
        homeKey,
        chatId: tab?.contentType === 'agent-session' ? (tab.entityId ?? null) : null
      }
    })
  )
  const now = useNow(SUBCHAT_CLOCK_MS, hasExpandedBots)
  const planned = useMemo(
    () =>
      attachProjectBotsToHeaders({
        rows: args.rows,
        groupBy: args.groupBy,
        collapsedGroups: args.collapsedGroups,
        projects: args.projects,
        projectHostSetups: args.projectHostSetups,
        projectBots,
        botHomes,
        chatTreesByBotKey,
        failedBotKeys,
        activeHomeKey: activeFront.homeKey,
        activeFrontChatId: activeFront.chatId,
        now
      }),
    [
      args.rows,
      args.groupBy,
      args.collapsedGroups,
      args.projects,
      args.projectHostSetups,
      projectBots,
      botHomes,
      chatTreesByBotKey,
      failedBotKeys,
      activeFront.homeKey,
      activeFront.chatId,
      now
    ]
  )
  useEffect(() => {
    publishRepresentedProjectBotKeys(owner, planned.representedBotKeys)
  }, [owner, planned.representedBotKeys])
  useEffect(() => () => clearRepresentedProjectBotKeys(owner), [owner])
  return planned.rows
}
