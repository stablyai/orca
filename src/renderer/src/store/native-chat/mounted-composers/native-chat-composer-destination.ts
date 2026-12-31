import {
  currentDraftScope,
  captureLaunchDraftDestination,
  nativeChatLaunchPromptDraftOwner
} from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import type { NativeChatComposerHandle } from './native-chat-composer-handle'

type Destination = {
  root: HTMLElement
  handle: { current: NativeChatComposerHandle | null }
  active: number
  primary: boolean
  scopeKey?: string
}
const destinations = new WeakMap<HTMLElement, Destination>()
const descendants = new WeakMap<HTMLElement, Set<Destination>>()
const primaryObservers = new WeakMap<HTMLElement, Set<() => void>>()
const scopes = new Map<string, Set<Destination>>()
const mounted = new Set<Destination>()
let activation = 0

/** Registration identity survives disabled transitions; toolbar clicks retain the last focused input. */
export function registerNativeChatComposerDestination(
  root: HTMLElement,
  handle: { current: NativeChatComposerHandle | null },
  primary: boolean,
  scopeKey?: string
): () => void {
  const previous = destinations.get(root)
  const entry: Destination = {
    root,
    handle,
    active: 0,
    primary,
    ...(scopeKey ? { scopeKey } : {})
  }
  destinations.set(root, entry)
  mounted.add(entry)
  const destination = scopeKey ? captureLaunchDraftDestination(scopeKey) : undefined
  if (scopeKey) {
    scopeKey = currentDraftScope(scopeKey)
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
    mounted.delete(entry)
    if (scopeKey) {
      const key = destination?.scopeKey ?? scopeKey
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

const LAUNCH_CARD = '[data-agent-launch-card]'
const START_PAGE = '[data-start-page]'
const UNFOCUSED_SPLIT = '[data-unfocused-split-group]'
// A bot item's comment box is none of these, and is never written to from outside.
const CHAT_SURFACES = `[data-native-chat-root], ${START_PAGE}, ${LAUNCH_CARD}`

function isShown(surface: Element | null): boolean {
  return surface?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === true
}

/** Whether one is on screen, its own box loaded or not; one still fading in already covers a chat. */
function isLaunchOpen(selector: string): boolean {
  return [...document.querySelectorAll(selector)].some((surface) =>
    surface.checkVisibility({ visibilityProperty: true })
  )
}

/** Whether a chat, start page, or launch card owns the front, even while its input cannot take text yet. */
export function hasChatSurfaceInFront(): boolean {
  return (
    isLaunchOpen(LAUNCH_CARD) ||
    isLaunchOpen(START_PAGE) ||
    [...document.querySelectorAll('[data-native-chat-root]')].some(
      (surface) => !surface.closest(UNFOCUSED_SPLIT) && isShown(surface)
    )
  )
}

/** Where a caller outside every chat may add to a draft: the message box of the one chat shown,
 *  started or about to be, or of the one used last when several are. Null when neither names one, or
 *  it takes no input now. */
export function nativeChatComposerInFront(): {
  handle: NativeChatComposerHandle
  element: HTMLElement
  /** The draft the box shows: another tab's chat in the same pane reuses `element`. */
  scopeKey: string | undefined
} | null {
  const visible = [...mounted].filter(
    ({ primary, root, handle }) => primary && handle.current && isShown(root.closest(CHAT_SURFACES))
  )
  // A launch card or start page covers the workspace behind it, focused yet or not.
  const cardOpen = isLaunchOpen(LAUNCH_CARD)
  const startOpen = !cardOpen && isLaunchOpen(START_PAGE)
  const shown = cardOpen
    ? visible.filter(({ root }) => root.closest(LAUNCH_CARD))
    : startOpen
      ? visible.filter(({ root }) => root.closest(START_PAGE))
      : visible.filter(({ root }) => !root.closest(UNFOCUSED_SPLIT))
  const selected = selectDestination(shown)
  if (!selected || (shown.length > 1 && selected.entry.active === 0)) {
    return null
  }
  const { entry, handle } = selected
  // A question card over the front chat's box never hands the text to another chat.
  return !entry.root.closest('[hidden], [inert]') && handle.acceptsText() && !handle.isComposing?.()
    ? {
        handle,
        element: entry.root,
        scopeKey: entry.scopeKey && currentDraftScope(entry.scopeKey)
      }
    : null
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

function selectDestination(
  entries: Iterable<Destination> = [],
  shownOnly = false
): { entry: Destination; handle: NativeChatComposerHandle } | null {
  let selected: { entry: Destination; handle: NativeChatComposerHandle } | null = null
  for (const entry of entries) {
    const current = entry.handle.current
    // A composer hidden behind a question card keeps its draft but must not take its keys or paste.
    if (!current || (shownOnly && entry.root.closest('[hidden], [inert]'))) {
      continue
    }
    if (
      !selected ||
      entry.active > selected.entry.active ||
      (entry.active === selected.entry.active && entry.primary)
    ) {
      selected = { entry, handle: current }
    }
  }
  return selected
}

export function nativeChatComposerScopeDestination(
  scopeKey: string
): NativeChatComposerHandle | null {
  return selectDestination(scopes.get(currentDraftScope(scopeKey)) ?? [])?.handle ?? null
}

export function moveNativeChatComposerDestinations(from: string, to: string): void {
  const target = scopes.get(to) ?? new Set<Destination>()
  for (const entry of scopes.get(from) ?? []) {
    target.add(entry)
  }
  scopes.delete(from)
  scopes.set(to, target)
}
