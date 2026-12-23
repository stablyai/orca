import { ipcMain } from 'electron'
import type { QuiboSecretAddress } from '../../shared/quibo/organisation-secrets'
import { isFullTrustUIRenderer } from './ui'
import { revealQuiboSecret } from '../quibo-control-room/organisation-secrets/organisation-secrets-service'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

/** Reveal is IPC, not RPC, so only Quibo's own window on this computer can ask for a value. */
export function registerQuiboSecretHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('quiboSecrets:reveal', (event, address: QuiboSecretAddress) => {
    if (!isFullTrustUIRenderer(event.sender)) {
      throw new Error('This page cannot see secrets.')
    }
    return revealQuiboSecret(address)
  })
}
