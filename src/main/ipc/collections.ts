import { ipcMain, type BrowserWindow } from 'electron'
import type { Collection } from '../../shared/collection-types'
import {
  CollectionCreate,
  CollectionSelector,
  CollectionUpdate
} from '../../shared/rpc-contract/collection-params'
import type { Store } from '../persistence/loading-store/store'
import { parseProjectGroupIpcArgs } from './repos/repo-ipc-arg-schemas'

function notifyReposChanged(mainWindow: BrowserWindow): void {
  if (!mainWindow.isDestroyed()) {
    mainWindow.webContents.send('repos:changed')
  }
}

export function registerCollectionHandlers(mainWindow: BrowserWindow, store: Store): void {
  ipcMain.removeHandler('collections:list')
  ipcMain.removeHandler('collections:create')
  ipcMain.removeHandler('collections:update')
  ipcMain.removeHandler('collections:delete')

  ipcMain.handle('collections:list', () => store.getCollections())

  ipcMain.handle('collections:create', (_event, rawArgs: unknown): Collection => {
    const args = parseProjectGroupIpcArgs(
      CollectionCreate,
      rawArgs,
      'invalid_collection_create_args'
    )
    const collection = store.createCollection(args)
    notifyReposChanged(mainWindow)
    return collection
  })

  ipcMain.handle('collections:update', (_event, rawArgs: unknown): Collection | null => {
    const args = parseProjectGroupIpcArgs(
      CollectionUpdate,
      rawArgs,
      'invalid_collection_update_args'
    )
    const updated = store.updateCollection(args.collectionId, args.updates)
    if (updated) {
      notifyReposChanged(mainWindow)
    }
    return updated
  })

  ipcMain.handle('collections:delete', (_event, rawArgs: unknown): boolean => {
    const args = parseProjectGroupIpcArgs(
      CollectionSelector,
      rawArgs,
      'invalid_collection_delete_args'
    )
    const deleted = store.deleteCollection(args.collectionId)
    if (deleted) {
      notifyReposChanged(mainWindow)
    }
    return deleted
  })
}
