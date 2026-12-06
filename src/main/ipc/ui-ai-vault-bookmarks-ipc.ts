import { ipcMain } from 'electron'
import {
  mutateAiVaultBookmarkState,
  normalizeAiVaultBookmarkState
} from '../../shared/ai-vault/bookmarks/ai-vault-bookmarks'
import { AiVaultBookmarkMutationParam } from '../../shared/rpc-contract/ai-vault/ai-vault-bookmark-params'
import type { Store } from '../persistence/loading-store/store'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export function registerUiAiVaultBookmarkHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('ui:getAiVaultBookmarks', () =>
    normalizeAiVaultBookmarkState(store.getUI().aiVaultBookmarks)
  )
  ipc.handle('ui:mutateAiVaultBookmarks', (_event, input: unknown) => {
    const state = mutateAiVaultBookmarkState(
      store.getUI().aiVaultBookmarks,
      AiVaultBookmarkMutationParam.parse(input)
    )
    store.updateUI({ aiVaultBookmarks: state })
    return state
  })
}
