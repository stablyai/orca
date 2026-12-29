import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useBotHomeWorkspaces, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { chatTreeRead } from '@/components/bots/chat-tree/use-bot-chat-tree'
import { watchBotHostRead } from '@/components/bots/hosts/use-bot-host-read'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeRead } from '#shared/bots/chat-tree/bot-chat-tree'
import { isProjectOwnedBot } from '#shared/bots/workspaces/project-bot'
import type { BotHomeOwner } from '#shared/bots/workspaces/bot-homes'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import {
  clearRepresentedProjectBotKeys,
  publishRepresentedProjectBotKeys
} from './project-bot-representation'
import { attachProjectBotsToHeaders } from './project-bot-rows'
import type { RenderRow } from './render-row'

const EMPTY_GROUPS: readonly BotHomeOwner[] = []
const EMPTY_CHAT_TREES: ReadonlyMap<string, BotChatTreeRead> = new Map()
const SUBCHAT_CLOCK_MS = 5 * 60_000

type ActiveFrontTab = { homeKey: string | null; chatId: string | null }
const EMPTY_ACTIVE_FRONT: ActiveFrontTab = { homeKey: null, chatId: null }

function createSnapshotCache() {
  let lastId = ''
  let lastSnaps: readonly (BotChatTreeRead | null)[] = []
  let lastMap: ReadonlyMap<string, BotChatTreeRead> = EMPTY_CHAT_TREES
  return (keys: readonly string[]): ReadonlyMap<string, BotChatTreeRead> => {
    if (keys.length === 0) {
      return EMPTY_CHAT_TREES
    }
    const id = keys.join('\u0001')
    const snaps = keys.map((key) => chatTreeRead.snapshot(key))
    if (
      id === lastId &&
      lastSnaps.length === snaps.length &&
      lastSnaps.every((snap, index) => Object.is(snap, snaps[index]))
    ) {
      return lastMap
    }
    const map = new Map<string, BotChatTreeRead>()
    for (let index = 0; index < keys.length; index += 1) {
      const snap = snaps[index]
      if (snap) {
        map.set(keys[index]!, snap)
      }
    }
    lastId = id
    lastSnaps = snaps
    lastMap = map
    return map
  }
}

function useProjectBotChatTrees(bots: readonly Bot[]): ReadonlyMap<string, BotChatTreeRead> {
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
  const trees = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (bots.length === 0) {
      return
    }
    const stops: (() => void)[] = []
    for (const bot of bots) {
      const ref = { hostId: bot.hostId, id: bot.id }
      const key = botRefKey(ref)
      if (!(chatTreeRead.landed(key) || chatTreeRead.reading(key))) {
        chatTreeRead.request(ref)
      }
      stops.push(watchBotHostRead(chatTreeRead, ref))
    }
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [bots])

  return trees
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
  const chatTreesByBotKey = useProjectBotChatTrees(expandedBots)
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
      if (!hasExpandedBots) {
        return EMPTY_ACTIVE_FRONT
      }
      const activeKey = s.activeWorkspaceKey ?? s.activeWorktreeId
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
