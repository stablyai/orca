import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import {
  moveBotToSidebarFolder,
  updateBotSidebarFolder,
  type BotSidebarFolder
} from '../../../../../shared/bots/bot-sidebar-folders'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export function createUiBotFolderActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  const save = (botSidebarFolders: BotSidebarFolder[]): void => {
    set({ botSidebarFolders })
    window.api.ui.set({ botSidebarFolders }).catch(console.error)
  }
  return {
    botSidebarFolders: [],
    createBotSidebarFolder: (name) =>
      save([
        ...get().botSidebarFolders,
        { id: createNonSecureContextUuid(), name, collapsed: false, botKeys: [] }
      ]),
    updateBotSidebarFolder: (folderId, patch) =>
      save(updateBotSidebarFolder(get().botSidebarFolders, folderId, patch)),
    deleteBotSidebarFolder: (folderId) =>
      save(get().botSidebarFolders.filter((folder) => folder.id !== folderId)),
    moveBotToSidebarFolder: (botKey, folderId) =>
      save(moveBotToSidebarFolder(get().botSidebarFolders, botKey, folderId))
  }
}
