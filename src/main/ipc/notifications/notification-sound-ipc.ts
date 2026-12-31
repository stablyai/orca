import { ipcMain } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { extname, normalize } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import {
  getEffectiveNotificationSoundId,
  type NotificationSettings,
  type NotificationSoundDataResult,
  type NotificationSoundPathResult
} from '#shared/notifications/notification-settings-types'
import {
  getSelectedNotificationSoundPath,
  NOTIFICATION_SOUND_MIME_BY_EXTENSION
} from './notification-sound-selection'
import { isOrcaSilencedByFocus } from '../../notifications/notification-focus-state'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const MAX_NOTIFICATION_SOUND_BYTES = 10 * 1024 * 1024

async function getNotificationSoundRevision(
  settings: NotificationSettings,
  path: string
): Promise<string | undefined> {
  // Bundled sounds never change, and asar stats are not stable between calls.
  if (getEffectiveNotificationSoundId(settings) !== 'custom') {
    return 'built-in'
  }
  try {
    const file = await stat(path, { bigint: true })
    return `${file.size}:${file.mtimeNs}:${file.ctimeNs}`
  } catch {
    return undefined
  }
}

export function registerNotificationSoundHandlers(
  store: Pick<Store, 'getSettings'>,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // Return paths and revisions so preload caching avoids repeat 10MB sound transfers.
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
      const settings = store.getSettings().notifications
      const selectedSound = getSelectedNotificationSoundPath(settings)
      if (!selectedSound.path) {
        return { ok: false, reason: selectedSound.reason ?? 'missing-path' }
      }
      const normalizedPath = normalize(selectedSound.path)
      if (!NOTIFICATION_SOUND_MIME_BY_EXTENSION.has(extname(normalizedPath).toLowerCase())) {
        return { ok: false, reason: 'unsupported-type' }
      }
      const revision = await getNotificationSoundRevision(settings, normalizedPath)
      return { ok: true, path: normalizedPath, revision }
    }
  )

  if (ipc === ipcMain) {
    ipcMain.removeHandler('notifications:loadSound')
  }
  ipc.handle('notifications:loadSound', async (): Promise<NotificationSoundDataResult> => {
    const settings = store.getSettings().notifications
    const selectedSound = getSelectedNotificationSoundPath(settings)
    if (!selectedSound.path) {
      return { ok: false, reason: selectedSound.reason ?? 'missing-path' }
    }

    const normalizedPath = normalize(selectedSound.path)

    const mimeType = NOTIFICATION_SOUND_MIME_BY_EXTENSION.get(extname(normalizedPath).toLowerCase())
    if (!mimeType) {
      return { ok: false, reason: 'unsupported-type' }
    }

    try {
      const fileStat = await stat(normalizedPath)
      if (!fileStat.isFile()) {
        return { ok: false, reason: 'invalid-path' }
      }
      if (fileStat.size > MAX_NOTIFICATION_SOUND_BYTES) {
        return { ok: false, reason: 'too-large' }
      }

      // Taken before the read, so a file replaced meanwhile reloads on the next play.
      const revision = await getNotificationSoundRevision(settings, normalizedPath)
      const data = await readFile(normalizedPath)
      return { ok: true, data: new Uint8Array(data), mimeType, path: normalizedPath, revision }
    } catch {
      return { ok: false, reason: 'read-failed' }
    }
  })
}
