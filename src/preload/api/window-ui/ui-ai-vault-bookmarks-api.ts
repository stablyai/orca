import { ipcRenderer } from 'electron'
import type {
  AiVaultBookmarkMutation,
  AiVaultBookmarkState
} from '../../../shared/ai-vault/bookmarks/ai-vault-bookmarks'

/** Session History bookmarks, kept in this desktop's UI state. Optional: a web client's host may predate them. */
export type AiVaultBookmarksUiApi = {
  getAiVaultBookmarks?: () => Promise<AiVaultBookmarkState>
  mutateAiVaultBookmarks?: (mutation: AiVaultBookmarkMutation) => Promise<AiVaultBookmarkState>
}

export const aiVaultBookmarksUiApi = {
  getAiVaultBookmarks: () => ipcRenderer.invoke('ui:getAiVaultBookmarks'),
  mutateAiVaultBookmarks: (mutation) => ipcRenderer.invoke('ui:mutateAiVaultBookmarks', mutation)
} satisfies AiVaultBookmarksUiApi
