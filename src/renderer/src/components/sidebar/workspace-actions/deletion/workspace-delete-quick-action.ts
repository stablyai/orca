import { useSyncExternalStore } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

let deleteModifierPressed = false
let listenersInstalled = false
const listeners = new Set<() => void>()

function notifyListeners(): void {
  for (const listener of listeners) {
    listener()
  }
}

function setDeleteModifierPressed(next: boolean): void {
  if (deleteModifierPressed === next) {
    return
  }
  deleteModifierPressed = next
  notifyListeners()
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.altKey || event.key === 'Alt') {
    setDeleteModifierPressed(true)
  }
}

function onKeyUp(event: KeyboardEvent): void {
  if (event.key === 'Alt' || !event.altKey) {
    setDeleteModifierPressed(false)
  }
}

function clearDeleteModifierPressed(): void {
  setDeleteModifierPressed(false)
}

function installListeners(): void {
  if (listenersInstalled || typeof window === 'undefined') {
    return
  }
  listenersInstalled = true
  // Clear transient Option/Alt state on blur so destructive affordances cannot remain visible.
  addAppKeyListener('keydown', onKeyDown)
  addAppKeyListener('keyup', onKeyUp)
  window.addEventListener('blur', clearDeleteModifierPressed)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', clearDeleteModifierPressed)
  }
}

function uninstallListeners(): void {
  if (!listenersInstalled || typeof window === 'undefined') {
    return
  }
  listenersInstalled = false
  removeAppKeyListener('keydown', onKeyDown)
  removeAppKeyListener('keyup', onKeyUp)
  window.removeEventListener('blur', clearDeleteModifierPressed)
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', clearDeleteModifierPressed)
  }
  clearDeleteModifierPressed()
}

function subscribeDeleteModifier(listener: () => void): () => void {
  listeners.add(listener)
  installListeners()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      uninstallListeners()
    }
  }
}

function getDeleteModifierSnapshot(): boolean {
  return deleteModifierPressed
}

function getServerDeleteModifierSnapshot(): boolean {
  return false
}

export function useWorkspaceDeleteModifierPressed(): boolean {
  return useSyncExternalStore(
    subscribeDeleteModifier,
    getDeleteModifierSnapshot,
    getServerDeleteModifierSnapshot
  )
}

export function canShowWorkspaceDeleteQuickAction(args: {
  deleteModifierPressed: boolean
  isDeleting: boolean
  isMainWorktree: boolean
  /**
   * An Orca Cloud workspace's own checkout, owned or paired. It is the cloud
   * workspace, not a repo's primary: the delete funnel destroys the sandbox after the cloud confirm.
   */
  cloudPrimary?: boolean
  isRuntimeUnreachable: boolean
  isRenaming: boolean
}): boolean {
  // Why: an unreachable paired host cannot delete, and its placeholder rows never report a main worktree.
  // An Orca Cloud workspace's own row stays deletable: the cloud destroys the sandbox, not the host.
  // While renaming, the button would sit over the rename input's end (Option also types dead keys).
  return (
    args.deleteModifierPressed &&
    !args.isDeleting &&
    (args.cloudPrimary === true || (!args.isMainWorktree && !args.isRuntimeUnreachable)) &&
    !args.isRenaming
  )
}
