import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import { normalizeSidebarBotsHeight } from '../../../../../shared/sidebar-bots-height'
import {
  EMPTY_BOT_SIDEBAR_FOLDERS,
  uniqueBotSidebarFolderName,
  withBotSidebarEntryFolder,
  withBotSidebarFolderCollapsed,
  withNewBotSidebarFolder,
  withRenamedBotSidebarFolder,
  withoutBotSidebarFolder
} from '../../../../../shared/bots/bot-sidebar-folders'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../shared/bots/bot-sidebar-view'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { normalizeVisibleExecutionHostIds } from '../../../../../shared/execution-host/execution-host'
import { botChatFoldKey, withBotChatFold } from '../../../../../shared/bots/bot-chat-tree'
import { BOT_ITEM_ACTIVITY_MARKS_MAX } from '../../../../../shared/bots/bot-item-activity-marks'
import { writeBotItemActivityMarks } from './bot-item-activity-marks-write'
import { withActivityMarkSeeds } from '../../../../../shared/agent-status/activity-marks/activity-mark-seeds'
import {
  ackBotSidebarFoldersWrite,
  noteBotSidebarFoldersWrite
} from './bot-sidebar-folders-hydration'

function commitBotSidebarFolders(
  set: UISliceSet,
  get: UISliceGet,
  botSidebarFolders: ReturnType<typeof withRenamedBotSidebarFolder>
): void {
  if (botSidebarFolders === get().botSidebarFolders) {
    return
  }
  const write = noteBotSidebarFoldersWrite(botSidebarFolders)
  set({ botSidebarFolders })
  // Ack only the latest write, so an older save's broadcast cannot roll a newer edit back.
  window.api.ui.set({ botSidebarFolders }).then(
    () => ackBotSidebarFoldersWrite(write),
    () => ackBotSidebarFoldersWrite(write)
  )
}

/** The bot sidebar's persisted preferences: its height, view, chat folds and hidden bot workspaces. */
export function createUiBotPreferenceActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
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
    botSidebarFolders: EMPTY_BOT_SIDEBAR_FOLDERS,
    createBotSidebarFolder: (baseName) => {
      const current = get().botSidebarFolders
      const id = createNonSecureContextUuid()
      const botSidebarFolders = withNewBotSidebarFolder(current, {
        id,
        name: uniqueBotSidebarFolderName(current, baseName),
        collapsed: false
      })
      if (botSidebarFolders === current) {
        return null
      }
      commitBotSidebarFolders(set, get, botSidebarFolders)
      return id
    },
    renameBotSidebarFolder: (folderId, name) => {
      commitBotSidebarFolders(
        set,
        get,
        withRenamedBotSidebarFolder(get().botSidebarFolders, folderId, name)
      )
    },
    deleteBotSidebarFolder: (folderId) => {
      commitBotSidebarFolders(set, get, withoutBotSidebarFolder(get().botSidebarFolders, folderId))
    },
    setBotSidebarFolderCollapsed: (folderId, collapsed) => {
      commitBotSidebarFolders(
        set,
        get,
        withBotSidebarFolderCollapsed(get().botSidebarFolders, folderId, collapsed)
      )
    },
    moveBotSidebarEntryToFolder: (entryId, folderId) => {
      commitBotSidebarFolders(
        set,
        get,
        withBotSidebarEntryFolder(get().botSidebarFolders, entryId, folderId)
      )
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
    setSidebarBotsHeight: (height) => {
      const normalized = normalizeSidebarBotsHeight(height)
      window.api.ui.set({ sidebarBotsHeight: normalized }).catch(console.error)
      set({ sidebarBotsHeight: normalized })
    },
    sidebarProjectsFirst: false,
    setSidebarProjectsFirst: (sidebarProjectsFirst) => {
      set({ sidebarProjectsFirst })
      window.api.ui.set({ sidebarProjectsFirst }).catch(console.error)
    }
  }
}
