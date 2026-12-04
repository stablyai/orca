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
  const leafId = parsedPaneKey?.tabId === tabId ? parsedPaneKey.leafId : undefined
  const entry: Destination = {
    root,
    handle,
    active: 0,
    primary,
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

export function nativeChatComposerDestination(
  root: HTMLElement | null,
  fallback: NativeChatComposerHandle | null
): NativeChatComposerHandle | null {
  return selectDestination(root ? descendants.get(root) : undefined, true) ?? fallback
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
): Destination | undefined {
  let selected: Destination | undefined
  for (const entry of entries) {
    // A composer hidden behind a question card keeps its draft but must not take its keys or paste.
    if (!entry.handle.current || (shownOnly && destinationHidden(entry))) {
      continue
    }
    if (!selected || preferredDestination(entry, selected)) {
      selected = entry
    }
  }
  return selected
}

function selectDestination(
  entries: Iterable<Destination> = [],
  shownOnly = false
): NativeChatComposerHandle | null {
  const selected = selectDestinationEntry(entries, shownOnly)
  return selected?.handle.current ?? null
}

export function nativeChatComposerScopeDestination(
  scopeKey: string
): NativeChatComposerHandle | null {
  return selectDestination(scopes.get(currentDraftScope(scopeKey)) ?? [])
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
