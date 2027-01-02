import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  BACKEND_AWAY_CHANGED,
  BACKEND_AWAY_READ,
  BACKEND_AWAY_RETRY
} from '#shared/backend/backend-service-constants'
import { windowOfSender } from '../window/app-window-registry'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { backendDocumentRole } from './backend-desktop-capabilities'
import type { BackendSupervisor } from './backend-supervisor'

function isFullWindow({ sender, senderFrame }: IpcMainInvokeEvent): boolean {
  return (
    senderFrame === sender.mainFrame &&
    backendDocumentRole(sender) === 'main' &&
    windowOfSender(sender)?.trust === 'full'
  )
}

/** Tells full windows since when a backend that was ready is gone; a failed new start keeps that time. */
export function installBackendAwayStatus(
  backend: Pick<BackendSupervisor, 'getConnectionState' | 'onConnectionStateChanged' | 'restart'>
): () => void {
  let wasReady = backend.getConnectionState().connected
  let awaySince: number | null = null
  const unsubscribe = backend.onConnectionStateChanged(({ connected, phase }) => {
    wasReady ||= connected
    const next = connected || !wasReady || phase === 'stopped' ? null : (awaySince ?? Date.now())
    if (next !== awaySince) {
      awaySince = next
      sendToAllFullWindows(BACKEND_AWAY_CHANGED, awaySince)
    }
  })
  ipcMain.handle(BACKEND_AWAY_READ, (event) => (isFullWindow(event) ? awaySince : null))
  ipcMain.handle(BACKEND_AWAY_RETRY, async (event) => {
    if (isFullWindow(event) && awaySince !== null) {
      await backend.restart()
    }
  })
  return () => {
    unsubscribe()
    ipcMain.removeHandler(BACKEND_AWAY_READ)
    ipcMain.removeHandler(BACKEND_AWAY_RETRY)
  }
}
