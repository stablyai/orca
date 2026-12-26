import { ipcMain, type IpcMainEvent } from 'electron'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

export function registerSettingsGetSyncHandler(
  read: () => Readonly<GlobalSettings> | Promise<Readonly<GlobalSettings>>
): () => void {
  const reply = (event: IpcMainEvent, value: Readonly<GlobalSettings> | null): void => {
    event.returnValue = value
  }
  const listener = (event: IpcMainEvent): void => {
    try {
      const value = read()
      if (isPromiseLike(value)) {
        void value.then(
          (resolved) => reply(event, resolved),
          () => reply(event, null)
        )
        return
      }
      reply(event, value)
    } catch {
      reply(event, null)
    }
  }
  ipcMain.on('settings:get-sync', listener)
  return () => {
    ipcMain.removeListener('settings:get-sync', listener)
  }
}
