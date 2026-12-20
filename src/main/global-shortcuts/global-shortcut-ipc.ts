import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import type {
  GlobalShortcutEdge,
  GlobalShortcutStatus
} from '../../shared/global-shortcuts/global-shortcut-status'
import type { KeybindingActionId } from '../../shared/keybindings/types'
import { registerLazyIpcHandleGroup } from '../ipc/lazy-ipc-handle-group'

// Windows that listen for an action's presses.
const listenersByAction = new Map<KeybindingActionId, Set<WebContents>>()
// Windows by focus, most recent last; re-subscribing (e.g. after a mode change) must not reorder them.
const focusOrder: WebContents[] = []
// A release goes where its press went, even if focus moved in between.
const pressTargets = new Map<KeybindingActionId, WebContents>()
// Answers status requests without loading the portal client, also when loading it failed.
const lastStatus = new Map<KeybindingActionId, GlobalShortcutStatus>()
const watched = new WeakSet<WebContents>()

function forget(contents: WebContents): void {
  for (const listeners of listenersByAction.values()) {
    listeners.delete(contents)
  }
  const index = focusOrder.indexOf(contents)
  if (index !== -1) {
    focusOrder.splice(index, 1)
  }
}

/** The most recently focused live listener; one never focused only when no focused one listens. */
function pressTarget(actionId: KeybindingActionId): WebContents | undefined {
  const listeners = listenersByAction.get(actionId)
  if (!listeners) {
    return undefined
  }
  const live = (contents: WebContents): boolean =>
    listeners.has(contents) && !contents.isDestroyed()
  return focusOrder.findLast(live) ?? [...listeners].findLast(live)
}

export function sendGlobalShortcutEdge(
  actionId: KeybindingActionId,
  edge: GlobalShortcutEdge
): void {
  const target = edge === 'release' ? pressTargets.get(actionId) : pressTarget(actionId)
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
  lastStatus.set(actionId, status)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('globalShortcuts:status', { actionId, status })
    }
  }
}

function watch(contents: WebContents): void {
  if (!watched.has(contents)) {
    watched.add(contents)
    contents.once('destroyed', () => forget(contents))
  }
}

/** Registers the renderer bridge at startup; the portal client loads on the first settings request. */
export function registerGlobalShortcutIpc(): void {
  ipcMain.on('globalShortcuts:listen', (event, actionId: KeybindingActionId) => {
    const listeners = listenersByAction.get(actionId) ?? new Set<WebContents>()
    listeners.add(event.sender)
    listenersByAction.set(actionId, listeners)
    watch(event.sender)
  })
  ipcMain.on('globalShortcuts:unlisten', (event, actionId: KeybindingActionId) =>
    listenersByAction.get(actionId)?.delete(event.sender)
  )
  app.on('browser-window-focus', (_event, window) => {
    const contents = window.webContents
    const index = focusOrder.indexOf(contents)
    if (index !== -1) {
      focusOrder.splice(index, 1)
    }
    focusOrder.push(contents)
    watch(contents)
  })
  ipcMain.handle(
    'globalShortcuts:getStatus',
    (_event, actionId: KeybindingActionId): GlobalShortcutStatus =>
      lastStatus.get(actionId) ?? { state: 'off' }
  )
  registerLazyIpcHandleGroup(['globalShortcuts:configure'], async (ipc) => {
    const service = await import('./global-shortcut-service')
    ipc.handle('globalShortcuts:configure', () => service.configureGlobalShortcuts())
  })
}
