import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import type { HistoryJumpResult } from './use-native-chat-history-jump'
import { NATIVE_CHAT_FOLLOW_REARM_PX } from '../scroll/native-chat-autoscroll'
import { nativeChatRowDrawnAbove } from '../virtualization/use-native-chat-viewport-align'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  NativeChatViewTabContext,
  type NativeChatViewTab,
  readNativeChatViewMemory,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'

// Why: a chat view released while hidden comes back where its reader left off, not at the end.
// A newer read generation can supersede the first page while the chat's read owner reactivates.
const MAX_RESTORE_ATTEMPTS = 5
/** A sequence can prove a bookmark is missing, but reaching it still takes one remote read per page. */
const NATIVE_CHAT_RESTORE_MAX_PAGES = 3

export type NativeChatReadingPosition = {
  messageId: string
  offset: number
  sequence?: number
  block?: { index: number; inset: number }
}

// Measure prose only on a jump, never on each scroll. Earlier paragraphs can rewrap while away.
const PROSE_BLOCKS = '[data-native-chat-quote-source] > *'

function readingBlock(row: HTMLElement, top: number): NativeChatReadingPosition['block'] {
  const blocks = row.querySelectorAll(PROSE_BLOCKS)
  for (const [index, block] of blocks.entries()) {
    const rect = block.getBoundingClientRect()
    if (rect.bottom > top) {
      return { index, inset: top - rect.top }
    }
  }
  return undefined
}

export function nativeChatReadingInset(
  row: HTMLElement,
  offset: number | undefined,
  block: NativeChatReadingPosition['block']
): number | undefined {
  if (!block) {
    return offset
  }
  const target = row.querySelectorAll(PROSE_BLOCKS)[block.index]
  const bounds = row.getBoundingClientRect()
  const drawnTop = bounds.top - nativeChatRowDrawnAbove(row, bounds.top)
  if (!target) {
    return Math.min(offset ?? 0, Math.max(0, bounds.bottom - drawnTop - 1))
  }
  const rect = target.getBoundingClientRect()
  return Math.max(0, rect.top - drawnTop + Math.min(block.inset, rect.height - 1))
}

function positionMemoryKey(positionKey: string): string {
  return `reading-position:${positionKey}`
}

export function hasNativeChatReadingPosition(tab: NativeChatViewTab, key: string): boolean {
  return readNativeChatViewMemory(tab, positionMemoryKey(key)) !== undefined
}

/**
 * The first row reaching below the viewport's top, by its message, and how far the reader is into it: a transcript
 * row, or a waiting message drawn after them. A reader past every row is held by the last one, further in.
 */
function readingPositionOf(
  container: HTMLElement,
  messageIdAt: (index: number) => string | null,
  waitingMessageIdAt: (index: number) => string | null,
  sequenceAt?: (index: number) => number | undefined,
  waitingSequenceAt?: (index: number) => number | undefined,
  trackBlock = false
): NativeChatReadingPosition | null {
  const top = container.getBoundingClientRect().top
  let anchor: HTMLElement | null = null
  let anchorTop = 0
  // Only the transcript's own rows: tool runs index their members with `data-index` too.
  for (const row of container.querySelectorAll<HTMLElement>(
    '[data-native-chat-window] > [data-index], [data-native-chat-waiting-index]'
  )) {
    anchor = row
    const bounds = row.getBoundingClientRect()
    anchorTop = bounds.top
    if (bounds.bottom > top) {
      break
    }
  }
  if (!anchor) {
    return null
  }
  const { index, nativeChatWaitingIndex } = anchor.dataset
  const parsedIndex = Number.parseInt(
    index === undefined ? (nativeChatWaitingIndex ?? '') : index,
    10
  )
  const messageId = index === undefined ? waitingMessageIdAt(parsedIndex) : messageIdAt(parsedIndex)
  const sequence =
    index === undefined ? waitingSequenceAt?.(parsedIndex) : sequenceAt?.(parsedIndex)
  // Measured from where the row draws, as a landing aligns it: a continuing row draws above its own top.
  const drawnTop = anchorTop - nativeChatRowDrawnAbove(anchor, anchorTop)
  return messageId
    ? {
        messageId,
        offset: Math.max(0, top - drawnTop),
        ...(trackBlock ? { block: readingBlock(anchor, top) } : {}),
        ...(sequence !== undefined ? { sequence } : {})
      }
    : null
}

/** Remembers the reading position when a reader away from the end leaves; a later fresh mount jumps back to it. */
export function useNativeChatReadingPosition({
  positionKey,
  isVisible,
  ready,
  scrollRef,
  readerAtEnd,
  messageIdAt,
  waitingMessageIdAt,
  sequenceAt,
  waitingSequenceAt,
  jumpTo,
  onGiveUp
}: {
  /** One per transcript: a session's main list and each subagent's list read separately. */
  positionKey: string
  isVisible: boolean
  ready: boolean
  scrollRef: React.RefObject<HTMLDivElement | null>
  readerAtEnd: (threshold?: number) => boolean
  /** The message a transcript row shows, for rows of any kind. */
  messageIdAt: (index: number) => string | null
  /** The message a waiting row shows. */
  waitingMessageIdAt: (index: number) => string | null
  /** Optional journal sequence anchor for the row at `index`. */
  sequenceAt?: (index: number) => number | undefined
  /** Optional journal sequence anchor for a waiting row at `index`. */
  waitingSequenceAt?: (index: number) => number | undefined
  jumpTo: (
    position: NativeChatReadingPosition,
    settled: (result: HistoryJumpResult) => void,
    /** Older pages left to this return, across its retries. */
    budget: { pages: number }
  ) => void
  /** One fallback after the final attempt, with the bookmark's remaining page allowance. */
  onGiveUp: (budget: { pages: number }) => void
}) {
  const tab = useContext(NativeChatViewTabContext)
  const key = positionMemoryKey(positionKey)
  // A reveal of a view that stayed mounted already holds its offset; only a fresh mount, or one whose restore
  // failed to load history, restores.
  const freshMountRef = useRef(true)
  // The restore in flight; an effect replay (StrictMode, a hide mid-restore) keeps the bookmark and retries it.
  const restoringRef = useRef<NativeChatReadingPosition | null>(null)
  // A restore that never read history: its bookmark waits for a later remount unless the reader moves on.
  const gaveUpRef = useRef(false)
  const latest = useRef({
    readerAtEnd,
    jumpTo,
    messageIdAt,
    waitingMessageIdAt,
    sequenceAt,
    waitingSequenceAt,
    onGiveUp
  })
  // Cached detached position from scroll events, used if a slot swap replaces DOM rows before cleanup runs.
  const cachedDetachedRef = useRef<{
    tabId: string
    key: string
    position: NativeChatReadingPosition | null
  } | null>(null)
  const lastTabIdRef = useRef<string | undefined>(tab?.tabId)
  const capturePosition = useCallback(
    (container: HTMLElement, purpose: 'memory' | 'jump-back' = 'memory') => {
      const current = latest.current
      const jumpBack = purpose === 'jump-back'
      return current.readerAtEnd(jumpBack ? NATIVE_CHAT_FOLLOW_REARM_PX : undefined)
        ? null
        : readingPositionOf(
            container,
            current.messageIdAt,
            current.waitingMessageIdAt,
            current.sequenceAt,
            current.waitingSequenceAt,
            jumpBack
          )
    },
    []
  )
  useLayoutEffect(() => {
    latest.current = {
      readerAtEnd,
      jumpTo,
      messageIdAt,
      waitingMessageIdAt,
      sequenceAt,
      waitingSequenceAt,
      onGiveUp
    }
  })
  // Swapping a persistent slot to another chat tab starts a fresh restore; switching transcripts within the same tab keeps freshMountRef.
  useLayoutEffect(() => {
    if (lastTabIdRef.current !== tab?.tabId) {
      lastTabIdRef.current = tab?.tabId
      freshMountRef.current = true
      gaveUpRef.current = false
      restoringRef.current = null
    }
  }, [tab?.tabId])
  // A given-up restore belongs to its own transcript; another one's bookmark is handled as usual.
  useLayoutEffect(() => {
    gaveUpRef.current = false
  }, [key])
  // Track detached scroll position passively so a slot swap still has the outgoing chat's position after commit.
  useEffect(() => {
    const container = scrollRef.current
    if (!isVisible || !ready || !tab || !container) {
      return
    }
    let frame = 0
    const capture = (): void => {
      frame = 0
      const position = capturePosition(container)
      cachedDetachedRef.current = { tabId: tab.tabId, key, position }
    }
    const onScroll = (): void => {
      if (frame === 0) {
        frame = requestAnimationFrame(capture)
      }
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [isVisible, ready, tab, key, scrollRef, capturePosition])
  // Leaving reads the rows while they are still laid out, before a hide takes them off the page.
  useLayoutEffect(() => {
    const container = scrollRef.current
    if (!isVisible || !ready || !tab) {
      return
    }
    return () => {
      if (restoringRef.current !== null) {
        restoringRef.current = null
        return
      }
      const cached = cachedDetachedRef.current
      const next =
        cached && cached.tabId === tab.tabId && cached.key === key
          ? cached.position
          : container
            ? capturePosition(container)
            : null
      if (next === null && (freshMountRef.current || gaveUpRef.current)) {
        return
      }
      freshMountRef.current = false
      gaveUpRef.current = false
      writeNativeChatViewMemory(tab, key, next ?? undefined, KEPT_TRANSCRIPTS_PER_TAB)
    }
  }, [isVisible, ready, tab, key, scrollRef, capturePosition])
  // Start the restore after visibility cleanup has canceled the previous history jump.
  useEffect(() => {
    if (!isVisible || !ready || !tab) {
      return
    }
    let cancelled = false
    let frame = 0
    const position = freshMountRef.current
      ? readNativeChatViewMemory<NativeChatReadingPosition>(tab, key)
      : undefined
    if (position === undefined) {
      freshMountRef.current = false
      if (!gaveUpRef.current) {
        writeNativeChatViewMemory(tab, key, undefined)
      }
    } else {
      restoringRef.current = position
      const budget = { pages: NATIVE_CHAT_RESTORE_MAX_PAGES }
      const attempt = (tries: number): void => {
        latest.current.jumpTo(
          position,
          (result) => {
            if (cancelled) {
              return
            }
            if (result === 'superseded' && tries < MAX_RESTORE_ATTEMPTS) {
              frame = requestAnimationFrame(() => attempt(tries + 1))
              return
            }
            restoringRef.current = null
            if (result !== 'landed' && result !== 'aborted') {
              latest.current.onGiveUp(budget)
              if (result === 'failed') {
                return
              }
              if (result !== 'missing') {
                // Keep the bookmark for remount without retrying on every reveal.
                freshMountRef.current = false
                gaveUpRef.current = true
                return
              }
            }
            // Landed, confirmed gone, or the reader moved on: the bookmark has done its job.
            freshMountRef.current = false
            if (readNativeChatViewMemory(tab, key) === position) {
              writeNativeChatViewMemory(tab, key, undefined)
            }
          },
          budget
        )
      }
      attempt(1)
    }
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [isVisible, ready, tab, key])
  const isRestoring = useCallback(() => restoringRef.current !== null, [])
  return { isRestoring, capturePosition }
}
