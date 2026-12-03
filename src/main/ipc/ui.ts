import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import { mainWindow, senderIs } from '../window/app-window-registry'
import type { Store } from '../persistence/loading-store/store'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { isFeatureInteractionId } from '../../shared/feature-education/interactions/feature-interactions'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import {
  isTrustedMainRendererSender,
  type MainRendererSender
} from './renderer-requests/main-renderer-sender-trust'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'
import { activityMarkRegistryFor } from '../runtime/client/activity-marks/activity-mark-registry'
import type { ActivityMarkPatch } from '../../shared/agent-status/activity-marks/activity-mark-patch'

const UI_JIRA_FILTER_IPC_CHANNELS = [
  'ui:getJiraQuickFilters',
  'ui:setJiraQuickFilters',
  'ui:getJiraSavedFilters',
  'ui:mutateJiraSavedFilters'
] as const

export function sendToTrustedUIRenderer(
  channel: string,
  payload: unknown,
  excludedWebContentsId?: number
): void {
  const renderer = getTrustedUIRendererWebContents(excludedWebContentsId)
  renderer?.send(channel, payload)
}

export function getTrustedUIRendererWebContents(
  excludedWebContentsId?: number
): WebContents | null {
  // Target only the main app UI; retained browser/utility windows cannot consume these events.
  const renderer = mainWindow()?.webContents
  if (!renderer || renderer.id === excludedWebContentsId) {
    return null
  }
  return renderer
}

export function getTrustedUIRendererWindow(): BrowserWindow | null {
  return mainWindow()
}

export function registerUIHandlers(store: Store): void {
  store.onUIChanged((ui) => sendToTrustedUIRenderer('ui:stateChanged', ui))

  registerLazyIpcHandleGroup(UI_JIRA_FILTER_IPC_CHANNELS, async (ipc) => {
    const { registerUiJiraFilterHandlers } = await import('./ui-jira-filters-ipc')
    registerUiJiraFilterHandlers(store, ipc)
  })
  ipcMain.handle('ui:get', () => {
    return store.getUI()
  })

  ipcMain.handle('ui:set', (_event, args: Partial<PersistedUIState>) => {
    // A window a WSL move rewrote under is stale until main reloads it.
    if (!isWslMoveWindowWriteHeld()) {
      store.updateUI(args)
    }
  })

  // The window's Activity marks go per key, so a paired device's change to another key is never overwritten.
  ipcMain.handle('ui:patchActivityMarks', (_event, patch: ActivityMarkPatch, live?: unknown) => {
    if (!isWslMoveWindowWriteHeld()) {
      const liveKeys =
        Array.isArray(live) && live.every((key) => typeof key === 'string') ? live : undefined
      activityMarkRegistryFor(store).apply(patch, liveKeys)
    }
  })

  ipcMain.handle('ui:recordFeatureInteraction', (_event, id: unknown) => {
    if (!isFeatureInteractionId(id)) {
      throw new Error('invalid_feature_interaction_id')
    }
    return store.recordFeatureInteraction(id)
  })

  ipcMain.removeAllListeners('ui:performNativePaste')
  ipcMain.on('ui:performNativePaste', (event, options?: { mode?: unknown }) => {
    if (!isTrustedUIRenderer(event.sender)) {
      return
    }
    // Unclaimed app-menu paste falls back only to the requesting window.
    const webContents = BrowserWindow.fromWebContents(event.sender)?.webContents
    if (options?.mode === 'paste-and-match-style') {
      webContents?.pasteAndMatchStyle()
      return
    }
    webContents?.paste()
  })

  ipcMain.removeAllListeners('ui:performNativeSelectionAction')
  ipcMain.on('ui:performNativeSelectionAction', (event, action: unknown) => {
    if (!isTrustedUIRenderer(event.sender) && !senderIs(event.sender, 'dashboard')) {
      return
    }
    const target = BrowserWindow.fromWebContents(event.sender)?.webContents
    if (action === 'copy') {
      target?.copy()
    } else if (action === 'select-all') {
      target?.selectAll()
    }
  })
}

export function isTrustedUIRenderer(sender: MainRendererSender): boolean {
  return isTrustedMainRendererSender(sender)
}
