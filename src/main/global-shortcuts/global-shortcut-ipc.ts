import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import type {
  GlobalShortcutEdge,
  GlobalShortcutStatus
} from '../../shared/global-shortcuts/global-shortcut-status'
import type { KeybindingActionId } from '../../shared/keybindings/types'
import { registerLazyIpcHandleGroup } from '../ipc/lazy-ipc-handle-group'

// Windows that listen for an action's presses; the most recently focused one gets them, like the in-window key.
const listenersByAction = new Map<KeybindingActionId, WebContents[]>()
// A release goes where its press went, even if focus moved in between.
const pressTargets = new Map<KeybindingActionId, WebContents>()
const watched = new WeakSet<WebContents>()

function removeListener(contents: WebContents, actionId?: KeybindingActionId): void {
  for (const [id, listeners] of listenersByAction) {
    if (actionId === undefined || actionId === id) {
      const index = listeners.indexOf(contents)
      if (index !== -1) {
        listeners.splice(index, 1)
      }
    }
  }
}

export function sendGlobalShortcutEdge(
  actionId: KeybindingActionId,
  edge: GlobalShortcutEdge
): void {
  const target =
    edge === 'release'
      ? pressTargets.get(actionId)
      : listenersByAction.get(actionId)?.findLast((contents) => !contents.isDestroyed())
  if (edge === 'release') {
    pressTargets.delete(actionId)
  } else if (target) {
    pressTargets.set(actionId, target)
  }
  if (target && !target.isDestroyed()) {
    target.send('globalShortcuts:edge', { actionId, edge })
  }
}

export function publishGlobalShortcutStatus(
  actionId: KeybindingActionId,
  status: GlobalShortcutStatus
): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('globalShortcuts:status', { actionId, status })
    }
  }
}

/** Registers the renderer bridge at startup; the portal client loads on the first status or settings request. */
export function registerGlobalShortcutIpc(): void {
  ipcMain.on('globalShortcuts:listen', (event, actionId: KeybindingActionId) => {
    removeListener(event.sender, actionId)
    const listeners = listenersByAction.get(actionId) ?? []
    listeners.push(event.sender)
    listenersByAction.set(actionId, listeners)
    if (!watched.has(event.sender)) {
      watched.add(event.sender)
      event.sender.once('destroyed', () => removeListener(event.sender))
    }
  })
  ipcMain.on('globalShortcuts:unlisten', (event, actionId: KeybindingActionId) =>
    removeListener(event.sender, actionId)
  )
  app.on('browser-window-focus', (_event, window) => {
    for (const listeners of listenersByAction.values()) {
      const index = listeners.indexOf(window.webContents)
      if (index !== -1) {
        listeners.splice(index, 1)
        listeners.push(window.webContents)
      }
    }
  })
  registerLazyIpcHandleGroup(
    ['globalShortcuts:getStatus', 'globalShortcuts:configure'],
    async (ipc) => {
      const service = await import('./global-shortcut-service')
      ipc.handle('globalShortcuts:getStatus', (_event, actionId: KeybindingActionId) =>
        service.getGlobalShortcutStatus(actionId)
      )
      ipc.handle('globalShortcuts:configure', () => service.configureGlobalShortcuts())
    }
  )
}
