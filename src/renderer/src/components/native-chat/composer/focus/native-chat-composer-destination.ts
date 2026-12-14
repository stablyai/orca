import {
  currentDraftScope,
  captureLaunchDraftDestination,
  nativeChatLaunchPromptDraftOwner
} from '../../drafts/native-chat-launch-draft-source'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'

type Destination = {
  root: HTMLElement
  handle: { current: NativeChatComposerHandle | null }
  active: number
  primary: boolean
  scopeKey?: string
  workspaceId?: string
  tabId?: string
  leafId?: string
}
const destinations = new WeakMap<HTMLElement, Destination>()
const descendants = new WeakMap<HTMLElement, Set<Destination>>()
const primaryObservers = new WeakMap<HTMLElement, Set<() => void>>()
const scopes = new Map<string, Set<Destination>>()
let activation = 0

/** Registration identity survives disabled transitions; toolbar clicks retain the last focused input. */
export function registerNativeChatComposerDestination(
  root: HTMLElement,
  handle: { current: NativeChatComposerHandle | null },
  primary: boolean,
  scopeKey?: string,
  workspaceId?: string,
  tabId?: string
): () => void {
  const previous = destinations.get(root)
  if (previous?.scopeKey) {
    const members = scopes.get(previous.scopeKey)
    members?.delete(previous)
    if (members?.size === 0) {
      scopes.delete(previous.scopeKey)
    }
  }
  const parsedPaneKey = scopeKey && tabId ? parsePaneKey(scopeKey) : null
  const leafId = parsedPaneKey && parsedPaneKey.tabId === tabId ? parsedPaneKey.leafId : undefined
  const entry: Destination = {
    root,
    handle,
    active: 0,
    primary,
    ...(scopeKey ? { scopeKey } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(tabId ? { tabId } : {}),
    ...(leafId ? { leafId } : {})
  }
  destinations.set(root, entry)
  const destination = scopeKey ? captureLaunchDraftDestination(scopeKey) : undefined
  if (scopeKey) {
    scopeKey = currentDraftScope(scopeKey)
    entry.scopeKey = scopeKey
    const members =
      (nativeChatLaunchPromptDraftOwner(scopeKey) && scopes.get(scopeKey)) || new Set<Destination>()
    members.add(entry)
    scopes.set(scopeKey, members)
  }
  const ancestors: HTMLElement[] = []
  for (let parent: HTMLElement | null = root; parent; parent = parent.parentElement) {
    ancestors.push(parent)
    const entries = descendants.get(parent) ?? new Set<Destination>()
    if (previous) {
      entries.delete(previous)
    }
    entries.add(entry)
    descendants.set(parent, entries)
  }
  if (primary) {
    for (const parent of ancestors) {
      const observers = primaryObservers.get(parent)
      if (observers) {
        for (const notify of observers) {
          notify()
        }
      }
    }
  }
  const activate = (): void => {
    entry.active = ++activation
  }
  root.addEventListener('focusin', activate)
  root.addEventListener('pointerdown', activate)
  return () => {
    if (scopeKey) {
      const key = entry.scopeKey ?? destination?.scopeKey ?? scopeKey
      const members = scopes.get(key)
      members?.delete(entry)
      if (members?.size === 0) {
        scopes.delete(key)
      }
    }
    root.removeEventListener('focusin', activate)
    root.removeEventListener('pointerdown', activate)
    for (const parent of ancestors) {
      descendants.get(parent)?.delete(entry)
    }
    if (destinations.get(root) === entry) {
      destinations.delete(root)
    }
  }
}

/** The chat's own message box under `root`, never a queued-message editor; null while it is not shown. */
export function nativeChatPrimaryComposer(
  root: HTMLElement | null
): { scopeKey: string; handle: NativeChatComposerHandle } | null {
  for (const entry of (root ? descendants.get(root) : undefined) ?? []) {
    const handle = entry.handle.current
    // Not while a question card hides it: Reply then does nothing.
    if (entry.primary && entry.scopeKey && handle && !entry.root.closest('[hidden], [inert]')) {
      return { scopeKey: entry.scopeKey, handle }
    }
  }
  return null
}

export function nativeChatComposerDestination(
  root: HTMLElement | null,
  fallback: NativeChatComposerHandle | null
): NativeChatComposerHandle | null {
  return selectDestination(root ? descendants.get(root) : undefined, true)?.handle ?? fallback
}

/** The shown message box in `root` that takes input, with the element it registered from. */
export function nativeChatComposerDestinationIn(
  root: HTMLElement
): { handle: NativeChatComposerHandle; element: HTMLElement } | null {
  const selected = selectDestination(descendants.get(root), true)
  return selected ? { handle: selected.handle, element: selected.entry.root } : null
}

/** The chat's primary message box in `root` (never a temporary queued-edit composer), preferring
 *  one that is currently shown and falling back to a mounted primary box hidden behind a card. */
export function nativeChatPrimaryComposerDestinationIn(
  root: HTMLElement
): { handle: NativeChatComposerHandle; element: HTMLElement } | null {
  const primaries = [...(descendants.get(root) ?? [])].filter(
    (entry) => entry.primary && entry.handle.current?.notesBlocked?.() !== 'editing'
  )
  const selected = selectDestination(primaries, true) ?? selectDestination(primaries, false)
  return selected ? { handle: selected.handle, element: selected.entry.root } : null
}

/** The live handle registered for `element`, or null if `element` is no longer registered. */
export function nativeChatComposerHandleForElement(
  element: HTMLElement
): NativeChatComposerHandle | null {
  return destinations.get(element)?.handle.current ?? null
}

/** Notifies when a primary message box registers under `root`. */
export function observeNativeChatPrimaryComposerIn(
  root: HTMLElement,
  onRegistered: () => void
): () => void {
  const observers = primaryObservers.get(root) ?? new Set<() => void>()
  observers.add(onRegistered)
  primaryObservers.set(root, observers)
  return () => {
    observers.delete(onRegistered)
    if (observers.size === 0) {
      primaryObservers.delete(root)
    }
  }
}

function destinationHidden(entry: Destination): boolean {
  return (
    entry.root.closest('[hidden], [inert]') !== null || entry.root.checkVisibility?.() === false
  )
}

function preferredDestination(candidate: Destination, selected: Destination): boolean {
  return (
    candidate.active > selected.active ||
    (candidate.active === selected.active && candidate.primary)
  )
}

function selectDestinationEntry(
  entries: Iterable<Destination> = [],
  shownOnly = false
): { entry: Destination; handle: NativeChatComposerHandle } | null {
  let selected: { entry: Destination; handle: NativeChatComposerHandle } | null = null
  for (const entry of entries) {
    // A composer hidden behind a question card keeps its draft but must not take its keys or paste.
    const handle = entry.handle.current
    if (!handle || (shownOnly && destinationHidden(entry))) {
      continue
    }
    if (!selected || preferredDestination(entry, selected.entry)) {
      selected = { entry, handle }
    }
  }
  return selected
}

function selectDestination(
  entries: Iterable<Destination> = [],
  shownOnly = false
): { entry: Destination; handle: NativeChatComposerHandle } | null {
  return selectDestinationEntry(entries, shownOnly)
}

export function nativeChatComposerScopeDestination(
  scopeKey: string
): NativeChatComposerHandle | null {
  return selectDestination(scopes.get(currentDraftScope(scopeKey)) ?? [])?.handle ?? null
}

/** The visible composer owned by one terminal or unified tab that can accept text right now. */
export function nativeChatComposerTabInsertionTarget(
  tabId: string,
  workspaceId: string,
  leafId?: string
): { scopeKey: string; handle: NativeChatComposerHandle } | null {
  let selected: Destination | undefined
  for (const entries of scopes.values()) {
    for (const entry of entries) {
      const handle = entry.handle.current
      if (
        entry.tabId !== tabId ||
        (entry.workspaceId !== undefined && entry.workspaceId !== workspaceId) ||
        (leafId !== undefined && entry.leafId !== leafId) ||
        !entry.scopeKey ||
        !handle?.acceptsText() ||
        destinationHidden(entry)
      ) {
        continue
      }
      if (!selected || preferredDestination(entry, selected)) {
        selected = entry
      }
    }
  }
  const handle = selected?.handle.current
  return selected?.scopeKey && handle
    ? { scopeKey: currentDraftScope(selected.scopeKey), handle }
    : null
}

export function moveNativeChatComposerDestinations(from: string, to: string): void {
  const target = scopes.get(to) ?? new Set<Destination>()
  for (const entry of scopes.get(from) ?? []) {
    entry.scopeKey = to
    target.add(entry)
  }
  scopes.delete(from)
  scopes.set(to, target)
}
