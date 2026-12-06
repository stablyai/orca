import { BrowserWindow, ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type {
  WakaTimeActivityEvent,
  WakaTimeOpenProject
} from '../../shared/wakatime/wakatime-types'
import { wakatimeService } from '../wakatime/wakatime-service'

let unsubscribeStatusBroadcast: (() => void) | null = null
const watchedRelaySenders = new Set<number>()

function isWakaTimeActivityEvent(value: unknown): value is WakaTimeActivityEvent {
  if (!value || typeof value !== 'object') {
    return false
  }
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.entity === 'string' &&
    typeof candidate.entityType === 'string' &&
    typeof candidate.category === 'string' &&
    typeof candidate.source === 'string'
  )
}

function isWakaTimeOpenProject(value: unknown): value is WakaTimeOpenProject {
  return (
    value !== null &&
    typeof value === 'object' &&
    'project' in value &&
    typeof value.project === 'string' &&
    'projectFolder' in value &&
    typeof value.projectFolder === 'string' &&
    'isRemote' in value &&
    typeof value.isRemote === 'boolean'
  )
}

export function registerWakaTimeHandlers(store: Store): void {
  wakatimeService.initialize(store)
  unsubscribeStatusBroadcast?.()
  unsubscribeStatusBroadcast = wakatimeService.subscribeStatus((snapshot) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('wakatime:status-changed', snapshot)
      }
    }
  })

  ipcMain.handle('wakatime:get-status', () => {
    return wakatimeService.getStatus()
  })

  ipcMain.on('wakatime:record-activity', (_event, payload: unknown) => {
    if (!isWakaTimeActivityEvent(payload)) {
      return
    }
    wakatimeService.recordActivity(payload)
    if (payload.isAiActivity) {
      wakatimeService.notifyAiActivity(payload.project, payload.projectFolder)
    }
  })

  ipcMain.on('wakatime:sync-open-projects', (event, payload: unknown) => {
    if (!Array.isArray(payload)) {
      return
    }
    const senderId = event.sender.id
    const sourceKey = `ipc:${senderId}`
    if (!watchedRelaySenders.has(senderId)) {
      watchedRelaySenders.add(senderId)
      event.sender.once('destroyed', () => {
        watchedRelaySenders.delete(senderId)
        wakatimeService.removeOpenProjectsSource(sourceKey)
      })
    }
    wakatimeService.syncOpenProjects(payload.filter(isWakaTimeOpenProject), sourceKey)
  })

  ipcMain.on('wakatime:set-remote-owned-hosts', (_event, payload: unknown) => {
    if (!Array.isArray(payload)) {
      return
    }
    wakatimeService.setRemoteOwnedHosts(
      payload.filter((id): id is string => typeof id === 'string' && id.length > 0)
    )
  })

  ipcMain.handle('wakatime:flush', async () => {
    return wakatimeService.flush()
  })

  ipcMain.handle('wakatime:toggle-pause', () => {
    return wakatimeService.togglePause()
  })

  ipcMain.handle('wakatime:set-api-key', async (_event, apiKey: unknown) => {
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new Error('WakaTime API key is required')
    }
    return wakatimeService.setApiKey(apiKey)
  })

  ipcMain.handle('wakatime:clear-api-key', async () => {
    return wakatimeService.clearApiKey()
  })

  ipcMain.handle('wakatime:set-oauth-token', async (_event, token: unknown) => {
    if (typeof token !== 'string' || !token.trim()) {
      throw new Error('WakaTime OAuth token is required')
    }
    return wakatimeService.setOAuthToken(token)
  })

  ipcMain.handle('wakatime:clear-oauth-token', async () => {
    return wakatimeService.clearOAuthToken()
  })

  ipcMain.handle('wakatime:install-cli', async () => {
    return wakatimeService.installCli()
  })

  ipcMain.handle('wakatime:refresh-today', async () => {
    await wakatimeService.refreshToday(true)
    return wakatimeService.getStatus()
  })

  ipcMain.handle('wakatime:health-check', async () => {
    return wakatimeService.runHealthCheck()
  })
}
