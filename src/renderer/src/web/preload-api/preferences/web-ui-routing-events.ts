import type { PreloadApi } from '../../../../../preload/api-types'

type ListenerPayload<F> = F extends (callback: (data: infer T) => void) => () => void ? T : never
export type WebFocusTerminalEvent = ListenerPayload<PreloadApi['ui']['onFocusTerminal']>
export type WebFocusEditorTabEvent = ListenerPayload<PreloadApi['ui']['onFocusEditorTab']>
export type WebActivateWorktreeEvent = ListenerPayload<PreloadApi['ui']['onActivateWorktree']>

const focusTerminalListeners = new Set<(data: WebFocusTerminalEvent) => void>()
const focusEditorTabListeners = new Set<(data: WebFocusEditorTabEvent) => void>()
const activateWorktreeListeners = new Set<(data: WebActivateWorktreeEvent) => void>()

function subscribe<T>(listeners: Set<(data: T) => void>, callback: (data: T) => void): () => void {
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
  }
}

function dispatch<T>(listeners: Set<(data: T) => void>, data: T): void {
  for (const listener of listeners) {
    listener(data)
  }
}

export function subscribeWebFocusTerminal(
  callback: (data: WebFocusTerminalEvent) => void
): () => void {
  return subscribe(focusTerminalListeners, callback)
}

export function subscribeWebFocusEditorTab(
  callback: (data: WebFocusEditorTabEvent) => void
): () => void {
  return subscribe(focusEditorTabListeners, callback)
}

export function subscribeWebActivateWorktree(
  callback: (data: WebActivateWorktreeEvent) => void
): () => void {
  return subscribe(activateWorktreeListeners, callback)
}

export function dispatchWebFocusTerminal(data: WebFocusTerminalEvent): void {
  dispatch(focusTerminalListeners, data)
}

export function dispatchWebFocusEditorTab(data: WebFocusEditorTabEvent): void {
  dispatch(focusEditorTabListeners, data)
}

export function dispatchWebActivateWorktree(data: WebActivateWorktreeEvent): void {
  dispatch(activateWorktreeListeners, data)
}
