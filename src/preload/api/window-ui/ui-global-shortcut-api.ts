import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  GlobalShortcutEdge,
  GlobalShortcutStatus
} from '../../../shared/global-shortcuts/global-shortcut-status'
import type { KeybindingActionId } from '../../../shared/keybindings/types'

export type GlobalShortcutUiApi = {
  /** Linux desktop only: where a shortcut handed to the desktop stands. */
  getGlobalShortcutStatus: (actionId: KeybindingActionId) => Promise<GlobalShortcutStatus>
  onGlobalShortcutStatus: (
    callback: (data: { actionId: KeybindingActionId; status: GlobalShortcutStatus }) => void
  ) => () => void
  /** Opens the desktop's shortcut settings; false when the desktop can't. */
  configureGlobalShortcuts: () => Promise<boolean>
  /** Presses and releases the desktop reports for the action, also while another app is in front. */
  onGlobalShortcut: (
    actionId: KeybindingActionId,
    callback: (edge: GlobalShortcutEdge) => void
  ) => () => void
}

// Main tracks one listen per window and action, so only the first subscribe and last unsubscribe reach it.
const subscriptionCounts = new Map<KeybindingActionId, number>()

export const globalShortcutUiApi = {
  getGlobalShortcutStatus: (actionId) => ipcRenderer.invoke('globalShortcuts:getStatus', actionId),
  onGlobalShortcutStatus: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { actionId: KeybindingActionId; status: GlobalShortcutStatus }
    ): void => callback(data)
    return subscribeToIpc('globalShortcuts:status', listener)
  },
  configureGlobalShortcuts: () => ipcRenderer.invoke('globalShortcuts:configure'),
  onGlobalShortcut: (actionId, callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { actionId: KeybindingActionId; edge: GlobalShortcutEdge }
    ): void => {
      if (data.actionId === actionId) {
        callback(data.edge)
      }
    }
    const unsubscribe = subscribeToIpc('globalShortcuts:edge', listener)
    const count = subscriptionCounts.get(actionId) ?? 0
    subscriptionCounts.set(actionId, count + 1)
    if (count === 0) {
      ipcRenderer.send('globalShortcuts:listen', actionId)
    }
    let subscribed = true
    return () => {
      if (!subscribed) {
        return
      }
      subscribed = false
      unsubscribe()
      const remaining = (subscriptionCounts.get(actionId) ?? 1) - 1
      subscriptionCounts.set(actionId, remaining)
      if (remaining === 0) {
        ipcRenderer.send('globalShortcuts:unlisten', actionId)
      }
    }
  }
} satisfies GlobalShortcutUiApi
