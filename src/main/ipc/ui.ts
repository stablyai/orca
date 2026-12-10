import { BrowserWindow, ipcMain, webContents, type WebContents } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { isFeatureInteractionId } from '../../shared/feature-education/interactions/feature-interactions'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import {
  isTrustedMainRendererSender,
  type MainRendererSender
} from './renderer-requests/main-renderer-sender-trust'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'
import { consumePendingNativePaste } from '../window/editing/app-menu-paste-request'
import { activityMarkRegistryFor } from '../runtime/client/activity-marks/activity-mark-registry'
import type { ActivityMarkPatch } from '../../shared/agent-status/activity-marks/activity-mark-patch'
import type { BotItemNotificationTarget } from '../../shared/bots/bot-notification-pane-keys'

const UI_JIRA_FILTER_IPC_CHANNELS = [
  'ui:getJiraQuickFilters',
  'ui:setJiraQuickFilters',
  'ui:getJiraSavedFilters',
  'ui:mutateJiraSavedFilters'
] as const

let trustedUIRendererWebContentsId: number | null = null
let pendingBotItemNotification: BotItemNotificationTarget | null = null

export function setTrustedUIRendererWebContentsId(webContentsId: number | null): void {
  if (trustedUIRendererWebContentsId !== webContentsId) {
    pendingBotItemNotification = null
  }
  trustedUIRendererWebContentsId = webContentsId
}

export function clearTrustedUIRendererWebContentsId(webContentsId: number): void {
  if (trustedUIRendererWebContentsId === webContentsId) {
    setTrustedUIRendererWebContentsId(null)
  }
}

export function publishBotItemNotification(target: BotItemNotificationTarget): void {
  pendingBotItemNotification = target
  sendToTrustedUIRenderer('ui:botLinkPending', undefined)
}

export function consumePendingBotItemNotification(): BotItemNotificationTarget | null {
  const target = pendingBotItemNotification
  pendingBotItemNotification = null
  return target
}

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
  // Target only trusted app UI; retained browser/utility windows cannot consume these events.
  const rendererId = trustedUIRendererWebContentsId
  if (rendererId == null || rendererId === excludedWebContentsId) {
    return null
  }
  const renderer = webContents.fromId(rendererId)
  if (!renderer || renderer.isDestroyed()) {
    return null
  }
  return renderer
}

export function getTrustedUIRendererWindow(): BrowserWindow | null {
  const renderer = getTrustedUIRendererWebContents()
  return renderer ? BrowserWindow.fromWebContents(renderer) : null
}

export function registerUIHandlers(
  store: Store,
  options: { isDashboardPopoutRenderer?: (sender: WebContents) => boolean } = {}
): void {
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

  // A popout's native paste can reach images and files, so it may only answer a paste main requested.
  const canRunNativePaste = (sender: WebContents): boolean =>
    isTrustedUIRenderer(sender) ||
    (options.isDashboardPopoutRenderer?.(sender) === true && consumePendingNativePaste(sender))

  ipcMain.removeAllListeners('ui:performNativePaste')
  ipcMain.on('ui:performNativePaste', (event, payload?: { mode?: unknown }) => {
    if (!canRunNativePaste(event.sender)) {
      return
    }
    // Unclaimed app-menu paste falls back only to the requesting window.
    const webContents = BrowserWindow.fromWebContents(event.sender)?.webContents
    if (payload?.mode === 'paste-and-match-style') {
      webContents?.pasteAndMatchStyle()
      return
    }
    webContents?.paste()
  })

  ipcMain.removeAllListeners('ui:performNativeSelectionAction')
  ipcMain.on('ui:performNativeSelectionAction', (event, action: unknown) => {
    if (
      !isTrustedUIRenderer(event.sender) &&
      options.isDashboardPopoutRenderer?.(event.sender) !== true
    ) {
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
  return isTrustedMainRendererSender(sender, trustedUIRendererWebContentsId)
}

export function isTrustedUIRendererMainFrame(event: {
  sender: MainRendererSender & { mainFrame: unknown }
  senderFrame: unknown
}): boolean {
  return (
    isTrustedUIRenderer(event.sender) &&
    event.senderFrame != null &&
    event.senderFrame === event.sender.mainFrame
  )
}
