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

const OTHER_MODIFIER_KEYS = new Set(['Shift', 'Control', 'Meta'])

export function deleteModifierPressedAfterKeyDown(
  event: Pick<KeyboardEvent, 'key' | 'altKey'>,
  pressed: boolean
): boolean {
  if (event.key === 'Alt') {
    return true
  }
  // Why: Option+key edits text (word jumps, dead keys), so it hides delete until Option is pressed again.
  return pressed && !(event.altKey && !OTHER_MODIFIER_KEYS.has(event.key))
}

function onKeyDown(event: KeyboardEvent): void {
  // Replayed browser shortcuts have no matching keyup in this window.
  if (event.isTrusted) {
    setDeleteModifierPressed(deleteModifierPressedAfterKeyDown(event, deleteModifierPressed))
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
  isRuntimeUnreachable: boolean
  isRenaming: boolean
}): boolean {
  // Why: an unreachable paired host cannot delete, and its placeholder rows never report a main worktree.
  // While renaming, the button would sit over the rename input's end (Option also types dead keys).
  return (
    args.deleteModifierPressed &&
    !args.isDeleting &&
    !args.isMainWorktree &&
    !args.isRuntimeUnreachable &&
    !args.isRenaming
  )
}
