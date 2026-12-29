import { ipcMain } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { extname, normalize } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type {
  NotificationSoundDataResult,
  NotificationSoundPathResult
} from '#shared/notifications/notification-settings-types'
import {
  getSelectedNotificationSoundPath,
  NOTIFICATION_SOUND_MIME_BY_EXTENSION
} from './notification-sound-selection'
import { isOrcaSilencedByFocus } from '../../notifications/notification-focus-state'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const MAX_NOTIFICATION_SOUND_BYTES = 10 * 1024 * 1024

async function inspectNotificationSound(
  path: string
): Promise<
  | { ok: true; revision: string }
  | { ok: false; reason: 'invalid-path' | 'too-large' | 'read-failed' }
> {
  try {
    const file = await stat(path, { bigint: true })
    if (!file.isFile()) {
      return { ok: false, reason: 'invalid-path' }
    }
    if (file.size > MAX_NOTIFICATION_SOUND_BYTES) {
      return { ok: false, reason: 'too-large' }
    }
    return {
      ok: true,
      revision: `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`
    }
  } catch {
    return { ok: false, reason: 'read-failed' }
  }
}

export function registerNotificationSoundHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // Return file metadata so unchanged sounds avoid repeat audio transfers.
  if (ipc === ipcMain) {
    ipcMain.removeHandler('notifications:resolveSoundPath')
  }
  ipc.handle(
    'notifications:resolveSoundPath',
    async (_event, options?: { force?: boolean }): Promise<NotificationSoundPathResult> => {
      // Custom audio bypasses OS notification muting; explicit previews bypass this gate.
      if (options?.force !== true && (await isOrcaSilencedByFocus())) {
        return { ok: false, reason: 'focus-active' }
      }
      const selectedSound = getSelectedNotificationSoundPath(store.getSettings().notifications)
      if (!selectedSound.path) {
        return { ok: false, reason: selectedSound.reason ?? 'missing-path' }
      }
      const normalizedPath = normalize(selectedSound.path)
      if (!NOTIFICATION_SOUND_MIME_BY_EXTENSION.has(extname(normalizedPath).toLowerCase())) {
        return { ok: false, reason: 'unsupported-type' }
      }
      const file = await inspectNotificationSound(normalizedPath)
      return file.ok ? { ...file, path: normalizedPath } : file
    }
  )

  if (ipc === ipcMain) {
    ipcMain.removeHandler('notifications:loadSound')
  }
  ipc.handle('notifications:loadSound', async (): Promise<NotificationSoundDataResult> => {
    const selectedSound = getSelectedNotificationSoundPath(store.getSettings().notifications)
    if (!selectedSound.path) {
      return { ok: false, reason: selectedSound.reason ?? 'missing-path' }
    }

    const normalizedPath = normalize(selectedSound.path)

    const mimeType = NOTIFICATION_SOUND_MIME_BY_EXTENSION.get(extname(normalizedPath).toLowerCase())
    if (!mimeType) {
      return { ok: false, reason: 'unsupported-type' }
    }

    const file = await inspectNotificationSound(normalizedPath)
    if (!file.ok) {
      return file
    }

    try {
      const data = await readFile(normalizedPath)
      const afterRead = await inspectNotificationSound(normalizedPath)
      // A replacement during the read must not be cached under the wrong revision.
      if (!afterRead.ok || afterRead.revision !== file.revision) {
        return { ok: false, reason: 'read-failed' }
      }
      return { ...file, data: new Uint8Array(data), mimeType, path: normalizedPath }
    } catch {
      return { ok: false, reason: 'read-failed' }
    }
  })
}
