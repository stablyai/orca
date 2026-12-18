import {
  normalizeBotSidebarFolders,
  type BotSidebarFolders
} from '../../../../../shared/bots/bot-sidebar-folders'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { UI_STORAGE_KEY, writeJson } from '../web-storage'

/** Folder layout is its own record so a folder save cannot write other browser preferences back. */
export const BOT_SIDEBAR_FOLDERS_STORAGE_KEY = 'orca.web.botSidebarFolders.v1'

export function readStoredBotSidebarFolders(): BotSidebarFolders | undefined {
  try {
    const raw = window.localStorage.getItem(BOT_SIDEBAR_FOLDERS_STORAGE_KEY)
    if (!raw) {
      return undefined
    }
    return normalizeBotSidebarFolders(JSON.parse(raw))
  } catch {
    return undefined
  }
}

export function writeStoredBotSidebarFolders(folders: BotSidebarFolders): void {
  window.localStorage.setItem(
    BOT_SIDEBAR_FOLDERS_STORAGE_KEY,
    JSON.stringify(normalizeBotSidebarFolders(folders))
  )
}

/** A shared-record write keeps the folder key, so a host refresh cannot publish a layout it read earlier. */
export function stampBotSidebarFolders<T extends object>(state: T): T {
  const stored = readStoredBotSidebarFolders()
  if (stored) {
    return { ...state, botSidebarFolders: stored }
  }
  if ('botSidebarFolders' in state && state.botSidebarFolders) {
    writeStoredBotSidebarFolders(normalizeBotSidebarFolders(state.botSidebarFolders))
  }
  return state
}

export function writeStampedWebUi(state: PersistedUIState): void {
  writeJson(UI_STORAGE_KEY, stampBotSidebarFolders(state))
}
