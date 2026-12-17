import { powerMonitor, type BrowserWindow, type WebContents } from 'electron'
import { BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD } from '../../../shared/backend/backend-runtime-contract'
import {
  fullAppWindows,
  isAppWindowRendererCrashed,
  onAppWindowsChanged,
  windowOfSender,
  isFullAppWindowKind
} from '../../window/app-window-registry'
import { isMainWindowVisible } from '../../window/visibility/main-window-visibility'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export function worktreeSenderWindow(sender: WebContents) {
  const entry = windowOfSender(sender)
  if (entry?.trust !== 'full' || !isFullAppWindowKind(entry.kind)) {
    throw new Error('Worktree requests require a full window')
  }
  return { kind: entry.kind, windowKey: entry.windowKey }
}

export function installBackendWorktreeVisibility(backend: BackendRuntimeControlClient) {
  const shown = new WeakSet<BrowserWindow>()
  const contents = new WeakMap<BrowserWindow, WebContents>()
  let connected = false
  const publish = (focused = false, reconnected = false, closedKey?: string): void => {
    if (!connected) {
      return
    }
    const windows = fullAppWindows().filter((entry) => !isAppWindowRendererCrashed(entry))
    let battery = false
    try {
      battery = powerMonitor.isOnBatteryPower()
    } catch {
      // An unavailable power API does not imply battery power.
    }
    const state = {
      live: windows.length > 0,
      visible: windows.some(({ window }) => shown.has(window) && isMainWindowVisible(window)),
      workspaceKeys: windows
        .filter((entry) => entry.kind === 'workspace')
        .map((entry) => entry.windowKey),
      unregisteredWorkspaceKey: closedKey,
      reconnected,
      focused,
      battery
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD, {
        channel: 'window:visibility',
        senderId: 0,
        args: [state]
      })
      .catch(() => {})
  }
  const refresh = () => publish()
  function reveal(this: BrowserWindow) {
    shown.add(this)
    refresh()
  }
  function focus(this: BrowserWindow) {
    shown.add(this)
    publish(true)
  }
  function watch(window: BrowserWindow) {
    window.on('show', reveal)
    window.on('restore', reveal)
    window.on('hide', refresh)
    window.on('minimize', refresh)
    window.on('focus', focus)
    contents.set(window, window.webContents)
    window.webContents.on('render-process-gone', refresh)
    window.webContents.on('did-finish-load', refresh)
  }
  function unwatch(window: BrowserWindow) {
    window.off('show', reveal)
    window.off('restore', reveal)
    window.off('hide', refresh)
    window.off('minimize', refresh)
    window.off('focus', focus)
    contents.get(window)?.off('render-process-gone', refresh)
    contents.get(window)?.off('did-finish-load', refresh)
  }
  for (const { window } of fullAppWindows()) {
    watch(window)
  }
  const unsubscribe = onAppWindowsChanged(({ type, entry }) => {
    if (entry.trust !== 'full') {
      return
    }
    if (type === 'registered') {
      watch(entry.window)
    } else {
      unwatch(entry.window)
    }
    const closedKey =
      type === 'unregistered' && entry.kind === 'workspace' ? entry.windowKey : undefined
    publish(false, false, closedKey)
  })
  powerMonitor.on('on-battery', refresh)
  powerMonitor.on('on-ac', refresh)
  return {
    connectionChanged(next: boolean, reconnected = false) {
      connected = next
      publish(false, reconnected)
    },
    dispose() {
      connected = false
      unsubscribe()
      powerMonitor.off('on-battery', refresh)
      powerMonitor.off('on-ac', refresh)
      for (const { window } of fullAppWindows()) {
        unwatch(window)
      }
    }
  }
}
