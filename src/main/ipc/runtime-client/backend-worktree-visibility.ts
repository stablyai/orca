import { powerMonitor, type BrowserWindow, type WebContents } from 'electron'
import { BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD } from '../../../shared/backend/backend-runtime-contract'
import {
  fullAppWindows,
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
  let connected = false
  const publish = (focused = false): void => {
    if (!connected) {
      return
    }
    const windows = fullAppWindows()
    let battery = false
    try {
      battery = powerMonitor.isOnBatteryPower()
    } catch {
      // An unavailable power API does not imply battery power.
    }
    const state = {
      live: windows.length > 0,
      visible: windows.some(({ window }) => isMainWindowVisible(window)),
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
  const focus = () => publish(true)
  function watch(window: BrowserWindow) {
    window.on('show', refresh)
    window.on('restore', refresh)
    window.on('hide', refresh)
    window.on('minimize', refresh)
    window.on('focus', focus)
  }
  function unwatch(window: BrowserWindow) {
    window.off('show', refresh)
    window.off('restore', refresh)
    window.off('hide', refresh)
    window.off('minimize', refresh)
    window.off('focus', focus)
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
    refresh()
  })
  powerMonitor.on('on-battery', refresh)
  powerMonitor.on('on-ac', refresh)
  return {
    connectionChanged(next: boolean) {
      connected = next
      refresh()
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
