import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import {
  normalizeSidebarThreadsPosition,
  swapSidebarSections
} from '../../../../../shared/sidebar-section-order'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  withBotSidebarPinnedKeys
} from '../../../../../shared/bots/bot-sidebar-view'
import { normalizeVisibleExecutionHostIds } from '../../../../../shared/execution-host/execution-host'
import { botChatFoldKey, withBotChatFold } from '../../../../../shared/bots/bot-chat-tree'
import { BOT_ITEM_ACTIVITY_MARKS_MAX } from '../../../../../shared/bots/bot-item-activity-marks'
import { writeBotItemActivityMarks } from './bot-item-activity-marks-write'
import { writeBotSidebarPinnedKeys } from './bot-sidebar-pinned-keys-write'
import { preserveStringArrayIdentity } from './ui-slice-hydration-array-identity'
import { withActivityMarkSeeds } from '../../../../../shared/agent-status/activity-marks/activity-mark-seeds'

/** The bot sidebar's persisted preferences: its height, view, chat folds and hidden bot workspaces. */
export function createUiBotPreferenceActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  const reconcilePinnedKeys = (persisted: readonly string[]): void => {
    set((state) => {
      const next = preserveStringArrayIdentity(state.botSidebarPinnedKeys, persisted)
      return next === state.botSidebarPinnedKeys ? state : { botSidebarPinnedKeys: next }
    })
  }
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
    botSidebarPinnedKeys: [],
    setBotSidebarPinned: (keys, pinned) => {
      const current = get().botSidebarPinnedKeys
      const botSidebarPinnedKeys = withBotSidebarPinnedKeys(current, keys, pinned)
      if (botSidebarPinnedKeys === current) {
        return
      }
      set({ botSidebarPinnedKeys })
      writeBotSidebarPinnedKeys(botSidebarPinnedKeys, reconcilePinnedKeys)
    },
    toggleBotSidebarPinned: (key) => {
      const current = get().botSidebarPinnedKeys
      const botSidebarPinnedKeys = withBotSidebarPinnedKeys(current, [key], !current.includes(key))
      if (botSidebarPinnedKeys === current) {
        return
      }
      set({ botSidebarPinnedKeys })
      writeBotSidebarPinnedKeys(botSidebarPinnedKeys, reconcilePinnedKeys)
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
    sidebarThreadsHeight: null,
    setSidebarSectionHeights: ({ bots, threads }) => {
      const heights = {
        ...(bots === undefined ? {} : { sidebarBotsHeight: normalizeSidebarBotsHeight(bots) }),
        ...(threads === undefined
          ? {}
          : { sidebarThreadsHeight: normalizeSidebarBotsHeight(threads) })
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
