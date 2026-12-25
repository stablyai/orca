import { ipcMain } from 'electron'
import { FILESYSTEM_DROP_CHANNELS } from '../../../shared/backend/backend-filesystem-ipc-channels'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { isFullTrustWindowSender } from '../app-window-registry'
import {
  registerDroppedPathPreparationOn,
  type DroppedPathPreparationState,
  type LoadLocalChatAttachmentStore
} from './dropped-path-preparation-registration'

let installed = false
let active: DroppedPathPreparationState

/** Process-scoped dropped-path IPC: installed once, survives main-window close, accepts any full window. */
export function registerDroppedPathPreparation(
  store: RuntimeStore,
  load: LoadLocalChatAttachmentStore
): void {
  active = { store, load }
  if (installed) {
    return
  }
  installed = true
  for (const channel of FILESYSTEM_DROP_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerDroppedPathPreparationOn({
    ipc: ipcMain,
    getActive: () => active,
    isFullTrustSender: isFullTrustWindowSender
  })
}
