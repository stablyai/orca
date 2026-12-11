import { useCallback, useSyncExternalStore } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

let deleteModifierPressed = false
let listenersInstalled = false
const listeners = new Set<() => void>()
const cardListeners = new Map<string, Set<() => void>>()
let hoveredCardKey: string | null = null

function notifyCardListeners(cardKey: string | null): void {
  if (!cardKey) {
    return
  }
  const set = cardListeners.get(cardKey)
  if (!set) {
    return
  }
  for (const listener of set) {
    listener()
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener()
  }
  notifyCardListeners(hoveredCardKey)
}

function setDeleteModifierPressed(next: boolean): void {
  if (deleteModifierPressed === next) {
    return
  }
  deleteModifierPressed = next
  notifyListeners()
}

export function setHoveredWorktreeCardForDeleteModifier(cardKey: string): void {
  if (hoveredCardKey === cardKey) {
    return
  }
  const previous = hoveredCardKey
  hoveredCardKey = cardKey
  if (deleteModifierPressed) {
    notifyCardListeners(previous)
    notifyCardListeners(cardKey)
  }
}

export function clearHoveredWorktreeCardForDeleteModifier(cardKey: string): void {
  if (hoveredCardKey !== cardKey) {
    return
  }
  hoveredCardKey = null
  if (deleteModifierPressed) {
    notifyCardListeners(cardKey)
  }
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

function hasAnySubscribers(): boolean {
  return listeners.size > 0 || cardListeners.size > 0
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
    if (!hasAnySubscribers()) {
      uninstallListeners()
    }
  }
}

function subscribeCardDeleteModifier(cardKey: string, listener: () => void): () => void {
  let set = cardListeners.get(cardKey)
  if (!set) {
    set = new Set()
    cardListeners.set(cardKey, set)
  }
  set.add(listener)
  installListeners()
  return () => {
    const current = cardListeners.get(cardKey)
    if (current) {
      current.delete(listener)
      if (current.size === 0) {
        cardListeners.delete(cardKey)
      }
    }
    if (!hasAnySubscribers()) {
      uninstallListeners()
    }
  }
}

const subscribeToNothing = (): (() => void) => () => {}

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

/** Notify only the hovered card on Option/Alt presses so terminal/editor Option+Arrow never re-renders the whole sidebar. */
export function useWorkspaceDeleteModifierPressedForCard(
  cardKey: string,
  enabled: boolean
): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled ? subscribeCardDeleteModifier(cardKey, listener) : subscribeToNothing(),
    [cardKey, enabled]
  )
  const getSnapshot = useCallback(
    () => enabled && deleteModifierPressed && hoveredCardKey === cardKey,
    [cardKey, enabled]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getServerDeleteModifierSnapshot)
}

export function canShowWorkspaceDeleteQuickAction(args: {
  deleteModifierPressed: boolean
  isDeleting: boolean
  isMainWorktree: boolean
  isRuntimeUnreachable: boolean
}): boolean {
  // Why: an unreachable paired host cannot delete, and its placeholder rows never report a main worktree.
  return (
    args.deleteModifierPressed &&
    !args.isDeleting &&
    !args.isMainWorktree &&
    !args.isRuntimeUnreachable
  )
}
