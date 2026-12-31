import type { StructuredAgentSessionViewerVisibility } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-coalescer'
import type { StructuredAgentSessionLiveTextViewer } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-live-text-viewer'
import type { StructuredAgentSessionReplyTextInterest } from './structured-agent-session-read-owner-contract'
import { tellChatReadListeners } from './chat-read-listener-guard'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'

// The window's recovered visibility: macOS can latch the document hidden after display sleep, and
// real input then proves it shown.
const documentHidden = (): boolean => typeof document !== 'undefined' && !getWindowParkVisible()
const documentVisible = (): boolean =>
  typeof document === 'undefined' || document.visibilityState === 'visible'

function subscribeWindowFocusRefresh(refresh: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  const onFocus = (): void => {
    if (documentVisible()) {
      refresh()
    }
  }
  window.addEventListener('focus', onFocus)
  return () => window.removeEventListener('focus', onFocus)
}

function subscribeDocumentShown(shown: () => void): () => void {
  if (typeof document === 'undefined') {
    return () => {}
  }
  return subscribeWindowParkVisibility(() => {
    if (!documentHidden()) {
      shown()
    }
  })
}

const activeHeldDrawnBySession = new Map<string, number>()
const inactiveHeldDrawnBySession = new Map<string, number>()
const heldDrawnListeners = new Map<string, Set<() => void>>()
/** Chats whose catch-up counts are kept; a chat past this is long closed, and at worst one reply of
 *  it draws its next words at once. */
const HELD_DRAWN_CHATS_KEPT = 64

function retainInactiveHeldDrawn(sessionId: string, count: number): void {
  inactiveHeldDrawnBySession.delete(sessionId)
  inactiveHeldDrawnBySession.set(sessionId, count)
  if (inactiveHeldDrawnBySession.size > HELD_DRAWN_CHATS_KEPT) {
    inactiveHeldDrawnBySession.delete(inactiveHeldDrawnBySession.keys().next().value!)
  }
}

/** Calls `changed` when this chat's held text is drawn, so its rows read the new count in that render. */
export function subscribeDocumentHeldDrawn(
  sessionId: string | undefined,
  changed: () => void
): () => void {
  if (sessionId === undefined) {
    return () => {}
  }
  let listeners = heldDrawnListeners.get(sessionId)
  if (!listeners) {
    listeners = new Set()
    heldDrawnListeners.set(sessionId, listeners)
    const count = inactiveHeldDrawnBySession.get(sessionId)
    if (count !== undefined) {
      inactiveHeldDrawnBySession.delete(sessionId)
      activeHeldDrawnBySession.set(sessionId, count)
    }
  }
  listeners.add(changed)
  let active = true
  return () => {
    if (!active) {
      return
    }
    active = false
    listeners.delete(changed)
    if (listeners.size === 0 && heldDrawnListeners.get(sessionId) === listeners) {
      heldDrawnListeners.delete(sessionId)
      const count = activeHeldDrawnBySession.get(sessionId)
      if (count !== undefined) {
        activeHeldDrawnBySession.delete(sessionId)
        retainInactiveHeldDrawn(sessionId, count)
      }
    }
  }
}

/** How many times a chat's text held while the window was hidden has been drawn; its text landing
 *  across a change was held. */
export function documentHeldDrawnCount(sessionId: string | undefined): number {
  return sessionId === undefined
    ? 0
    : (activeHeldDrawnBySession.get(sessionId) ?? inactiveHeldDrawnBySession.get(sessionId) ?? 0)
}

/** Record that held or staged catch-up text for a chat is being published so rows draw it at once. */
export function markDocumentHeldDrawn(sessionId: string): void {
  const count = documentHeldDrawnCount(sessionId) + 1
  const listeners = heldDrawnListeners.get(sessionId)
  if (listeners) {
    activeHeldDrawnBySession.set(sessionId, count)
    tellChatReadListeners('held-drawn', listeners)
  } else {
    retainInactiveHeldDrawn(sessionId, count)
  }
}

/** A minimized or hidden window merges a chat's streaming text until it shows, then draws it once. */
export function documentViewerVisibility(
  sessionId: string,
  sendsShownTail?: () => boolean
): StructuredAgentSessionViewerVisibility {
  return {
    ...(sendsShownTail ? { sendsShownTail } : {}),
    hidden: documentHidden,
    heldDrawn: () => markDocumentHeldDrawn(sessionId),
    subscribeShown: subscribeDocumentShown
  }
}

const UNHIDE_FOCUS_DEDUPE_MS = 250

/** A read runs only while a view of its chat is shown in a tab, so its window's visibility is
 *  whether the chat is on screen; it takes live text only while a reader draws reply text. */
export function documentLiveTextViewer(
  supported: StructuredAgentSessionLiveTextViewer['supported'],
  setShown: StructuredAgentSessionLiveTextViewer['setShown'],
  replyText?: StructuredAgentSessionReplyTextInterest
): StructuredAgentSessionLiveTextViewer {
  let wasHidden = documentHidden()
  let lastUnhiddenAt = -Infinity
  return {
    supported,
    shown: () => !documentHidden() && (replyText?.shown() ?? true),
    subscribeShown: (changed) => {
      const stopWindow =
        typeof document === 'undefined'
          ? () => {}
          : subscribeWindowParkVisibility(() => {
              const hidden = documentHidden()
              if (wasHidden && !hidden) {
                lastUnhiddenAt = Date.now()
              }
              wasHidden = hidden
              changed()
            })
      const stopReaders = replyText?.subscribe(changed) ?? (() => {})
      return () => {
        stopWindow()
        stopReaders()
      }
    },
    subscribeRefresh: (refresh) => {
      const onRefresh = (): void => {
        if (documentVisible() && (replyText?.shown() ?? true)) {
          refresh()
        }
      }
      const onFocusRefresh = (): void => {
        if (Date.now() - lastUnhiddenAt < UNHIDE_FOCUS_DEDUPE_MS) {
          return
        }
        onRefresh()
      }
      let stopFocus: (() => void) | null = null
      const syncFocusListener = (): void => {
        const wantsFocus = replyText?.shown() ?? true
        if (wantsFocus && !stopFocus) {
          stopFocus = subscribeWindowFocusRefresh(onFocusRefresh)
        } else if (!wantsFocus && stopFocus) {
          stopFocus()
          stopFocus = null
        }
      }
      syncFocusListener()
      const stopReaderInterest = replyText?.subscribe(syncFocusListener) ?? (() => {})
      const stopReaders = replyText?.subscribeRefresh?.(onRefresh) ?? (() => {})
      return () => {
        stopFocus?.()
        stopFocus = null
        stopReaderInterest()
        stopReaders()
      }
    },
    setShown
  }
}

// Per chat, its drawn streaming replies and those drawn only at their saves, each counted per
// drawing (a chat can show in two panes), and who to tell when either changes.
const streamingRows = new Map<string, Map<string, number>>()
const savesOnlyRows = new Map<string, Map<string, number>>()
const savesOnlyWatchers = new Map<string, Set<() => void>>()

function countRow(
  rows: Map<string, Map<string, number>>,
  sessionId: string,
  rowKey: string
): () => void {
  const counts = rows.get(sessionId) ?? new Map<string, number>()
  counts.set(rowKey, (counts.get(rowKey) ?? 0) + 1)
  rows.set(sessionId, counts)
  savesOnlyWatchers.get(sessionId)?.forEach((changed) => changed())
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const left = (counts.get(rowKey) ?? 1) - 1
    if (left > 0) {
      counts.set(rowKey, left)
    } else {
      counts.delete(rowKey)
    }
    if (counts.size === 0 && rows.get(sessionId) === counts) {
      rows.delete(sessionId)
    }
    savesOnlyWatchers.get(sessionId)?.forEach((changed) => changed())
  }
}

/** A drawn streaming reply of a chat. Returns the release. */
export function documentRowStreams(sessionId: string, rowKey: string): () => void {
  return countRow(streamingRows, sessionId, rowKey)
}

/** A streaming reply that fell back to its saves. When every streaming reply its chat draws has,
 *  the chat takes no live text, so the host sends what it would discard no more. */
export function documentRowShowsSavesOnly(sessionId: string, rowKey: string): () => void {
  return countRow(savesOnlyRows, sessionId, rowKey)
}

export function documentShowsSavesOnly(sessionId: string): boolean {
  const savesOnly = savesOnlyRows.get(sessionId)
  if (!savesOnly || savesOnly.size === 0) {
    return false
  }
  // Another drawn reply still streaming live keeps the chat's live text.
  // Counted per drawing: a pane of the same reply still drawing live keeps it too.
  for (const [rowKey, drawings] of streamingRows.get(sessionId) ?? []) {
    if ((savesOnly.get(rowKey) ?? 0) < drawings) {
      return false
    }
  }
  return true
}

export function subscribeDocumentSavesOnly(sessionId: string, changed: () => void): () => void {
  const watchers = savesOnlyWatchers.get(sessionId) ?? new Set<() => void>()
  watchers.add(changed)
  savesOnlyWatchers.set(sessionId, watchers)
  return () => {
    watchers.delete(changed)
    if (watchers.size === 0 && savesOnlyWatchers.get(sessionId) === watchers) {
      savesOnlyWatchers.delete(sessionId)
    }
  }
}

/** A chat's reply-text interest, withdrawn while one of its streaming replies shows only saves. */
export function withDocumentSavesOnly(
  sessionId: string,
  readers: StructuredAgentSessionReplyTextInterest
): StructuredAgentSessionReplyTextInterest {
  return {
    shown: () => !documentShowsSavesOnly(sessionId) && readers.shown(),
    subscribe: (changed) => {
      const stopReaders = readers.subscribe(changed)
      const stopSavesOnly = subscribeDocumentSavesOnly(sessionId, changed)
      return () => {
        stopReaders()
        stopSavesOnly()
      }
    },
    ...(readers.subscribeRefresh ? { subscribeRefresh: readers.subscribeRefresh } : {})
  }
}
