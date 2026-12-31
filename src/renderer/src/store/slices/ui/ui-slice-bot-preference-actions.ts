import type { UISlice } from './ui-slice-contract'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import {
  normalizeSidebarThreadsPosition,
  swapSidebarSections
} from '../../../../../shared/sidebar-section-order'
import {
  DEFAULT_BOT_PAGE_LAYOUT,
  isBotPageChatHidden,
  withBotPageChatHidden,
  withBotPagePanelWidth
} from '#shared/bots/layout/bot-page-layout'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../shared/bots/sidebar/bot-sidebar-view'
import { normalizeVisibleExecutionHostIds } from '../../../../../shared/execution-host/execution-host'
import { botChatFoldKey, withBotChatFold } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import { withBotGroupItemsScope } from '../../../../../shared/bots/groups/bot-group-items-scope-choice'
import { BOT_ITEM_ACTIVITY_MARKS_MAX } from '../../../../../shared/bots/items/bot-item-activity-marks'
import { writeBotItemActivityMarks } from './bot-item-activity-marks-write'
import { withActivityMarkSeeds } from '../../../../../shared/agent-status/activity-marks/activity-mark-seeds'
import type { AppStoreGet, AppStoreSet } from '../../types'

/** The bot sidebar's persisted preferences: its height, view, chat folds and hidden bot workspaces. */
export function createUiBotPreferenceActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    hideBotCreatedWorkspaces: true,
    setHideBotCreatedWorkspaces: (v) => {
      set({ hideBotCreatedWorkspaces: v })
      window.api.ui.set({ hideBotCreatedWorkspaces: v }).catch(console.error)
    },
    botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
    setBotSidebarView: (patch) => {
      const botSidebarView = { ...get().botSidebarView, ...patch }
      set({ botSidebarView })
      window.api.ui.set({ botSidebarView }).catch(console.error)
    },
    botPageLayout: DEFAULT_BOT_PAGE_LAYOUT,
    setBotPageChatHidden: (workspaceKey, hidden) => {
      const current = get().botPageLayout
      const botPageLayout = withBotPageChatHidden(current, workspaceKey, hidden)
      if (botPageLayout === current) {
        return
      }
      set({ botPageLayout })
      if (typeof window !== 'undefined' && typeof window.api?.ui?.set === 'function') {
        window.api.ui.set({ botPageLayout }).catch(console.error)
      }
    },
    toggleBotPageChatHidden: (workspaceKey) => {
      const current = get().botPageLayout
      const botPageLayout = withBotPageChatHidden(
        current,
        workspaceKey,
        !isBotPageChatHidden(current, workspaceKey)
      )
      if (botPageLayout === current) {
        return
      }
      set({ botPageLayout })
      if (typeof window !== 'undefined' && typeof window.api?.ui?.set === 'function') {
        window.api.ui.set({ botPageLayout }).catch(console.error)
      }
    },
    setBotPagePanelWidth: (width) => {
      const current = get().botPageLayout
      const botPageLayout = withBotPagePanelWidth(current, width)
      if (botPageLayout === current) {
        return
      }
      set({ botPageLayout })
      if (typeof window !== 'undefined' && typeof window.api?.ui?.set === 'function') {
        window.api.ui.set({ botPageLayout }).catch(console.error)
      }
    },
    botsVisibleHostIds: null,
    setBotsVisibleHostIds: (ids) => {
      const botsVisibleHostIds = normalizeVisibleExecutionHostIds(ids)
      set({ botsVisibleHostIds })
      window.api.ui.set({ botsVisibleHostIds }).catch(console.error)
    },
    botChatFolds: {},
    botChatFold: (hostId, botId, chatId) =>
      get().botChatFolds[botChatFoldKey(hostId, botId, chatId)],
    setBotChatFold: (hostId, botId, chatId, fold) => {
      const key = botChatFoldKey(hostId, botId, chatId)
      const botChatFolds = withBotChatFold(get().botChatFolds, key, fold)
      set({ botChatFolds })
      window.api.ui.set({ botChatFolds }).catch(console.error)
    },
    botGroupItemsEverywhere: [],
    setBotGroupItemsScope: (groupKey, scope) => {
      const botGroupItemsEverywhere = withBotGroupItemsScope(
        get().botGroupItemsEverywhere,
        groupKey,
        scope
      )
      set({ botGroupItemsEverywhere })
      window.api.ui.set({ botGroupItemsEverywhere }).catch(console.error)
    },
    botItemActivityMarks: {},
    applyBotItemActivityMarks: (patch) => {
      const current = get().botItemActivityMarks
      let next: typeof current | null = null
      for (const [key, mark] of Object.entries(patch)) {
        if (mark === null ? !Object.hasOwn(current, key) : current[key] === mark) {
          continue
        }
        next ??= { ...current }
        if (mark === null) {
          delete next[key]
        } else {
          delete next[key]
          next[key] = mark
        }
      }
      if (!next) {
        return
      }
      // Insertion order is last-written order, so overflow drops the marks touched longest ago.
      const keys = Object.keys(next)
      for (let index = 0; index < keys.length - BOT_ITEM_ACTIVITY_MARKS_MAX; index++) {
        delete next[keys[index]]
      }
      set({ botItemActivityMarks: next })
      writeBotItemActivityMarks(next)
    },
    activityMarkSeeds: [],
    addActivityMarkSeed: (key) => {
      const current = get().activityMarkSeeds
      if (current.includes(key)) {
        return
      }
      const activityMarkSeeds = withActivityMarkSeeds(current, [key])
      set({ activityMarkSeeds })
      // Called from sync code paths: a throwing bridge must not break them.
      new Promise<unknown>((resolve) =>
        resolve(window.api.ui.set({ activityMarkSeeds: [...activityMarkSeeds] }))
      ).catch(console.error)
    },
    sidebarBotsHeight: null,
    sidebarBotsHeightIsExact: false,
    sidebarThreadsHeight: null,
    sidebarThreadsSizedWithoutProjects: false,
    setSidebarSectionHeights: ({
      bots,
      threads,
      botsHeightIsExact,
      threadsSizedWithoutProjects
    }) => {
      const saved = get()
      const isExact = botsHeightIsExact ?? saved.sidebarBotsHeightIsExact
      const sizedWithoutProjects =
        threadsSizedWithoutProjects ?? saved.sidebarThreadsSizedWithoutProjects
      const heights = {
        ...(bots === undefined ? {} : { sidebarBotsHeight: normalizeSidebarBotsHeight(bots) }),
        ...(threads === undefined
          ? {}
          : { sidebarThreadsHeight: normalizeSidebarBotsHeight(threads) }),
        // Kept in the same write: each desktop write echoes every saved height back.
        ...(isExact === saved.sidebarBotsHeightIsExact
          ? {}
          : { sidebarBotsHeightIsExact: isExact }),
        ...(sizedWithoutProjects === saved.sidebarThreadsSizedWithoutProjects
          ? {}
          : { sidebarThreadsSizedWithoutProjects: sizedWithoutProjects })
      }
      window.api.ui.set(heights).catch(console.error)
      set(heights)
    },
    sidebarProjectsFirst: false,
    sidebarThreadsPosition: normalizeSidebarThreadsPosition(undefined),
    swapSidebarSections: (a, b) => {
      const order = swapSidebarSections(get(), a, b)
      set(order)
      window.api.ui.set(order).catch(console.error)
    }
  }
}
