// Page until the target renders, checking committed state after each page; stop on no progress, omission, page bound or aborted navigation.

import { useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { NativeChatCatchUp } from '../history/native-chat-catch-up'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'

/** Bound runaway paging beyond any expected session size. */
export const NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES = 1000

/** A rail pick, or the subagent a view shows, whose spawn may sit in older history. */
export type NativeChatHistoryJumpTarget =
  | { kind: 'rail'; id: string }
  | { kind: 'bot-question'; itemUid: string; questionId: string; requestId: number }
  /** `budget` counts down the older pages it may read, shared by every try; spent, it is `budget-exhausted`. */
  | {
      kind: 'item'
      id: string
      offset?: number
      sequence?: number
      budget?: { pages: number }
      /** Open the closed turn that hides the message. */
      unfold?: true
    }
  | { kind: 'subagent'; agentId: string }

/** What the committed transcript can do for a target now; `failed` means a page could not load, `budget-exhausted` means the page limit stopped before proving absence. */
export type HistoryJumpResult =
  | 'landed'
  | 'missing'
  | 'budget-exhausted'
  | 'failed'
  | 'aborted'
  | 'superseded'

export type NativeChatHistoryJumpStep = (
  target: NativeChatHistoryJumpTarget
) => 'landed' | 'page' | 'stop' | 'unfolding'

/** A rail pick lands once its message has a slot; an omitted one stops. */
export function nativeChatRailJumpStep(
  items: readonly NativeChatRailItem[],
  id: string,
  jumpToLoaded: (item: NativeChatRailItem) => void
): ReturnType<NativeChatHistoryJumpStep> {
  const target = items.find((item) => item.id === id)
  if (!target) {
    return 'stop'
  }
  if (target.slotIndex === null) {
    return 'page'
  }
  jumpToLoaded(target)
  return 'landed'
}

export function useNativeChatHistoryJump({
  step,
  sessionKey,
  readCurrent,
  catchUp = null,
  oldestSequence = Infinity,
  isVisible,
  holdHistory,
  loadEarlier
}: {
  step: NativeChatHistoryJumpStep
  /** A change abandons the jump: its target belongs to the previous session. */
  sessionKey: string
  readCurrent?: boolean
  catchUp?: NativeChatCatchUp
  /** The oldest loaded row; a waiting jump looks again only once older ones load, never as the tail grows. */
  oldestSequence?: number
  /** Hiding the pane abandons the jump too: a hidden lane stops reading, so a page never lands. */
  isVisible: boolean
  /** Keeps the pages a jump reads; called only once it reads one. */
  holdHistory: () => void
  loadEarlier: () => Promise<NativeChatOlderPageResult>
}): {
  pending: NativeChatHistoryJumpTarget | null
  start: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  abort: () => void
} {
  const [pending, setPending] = useState<NativeChatHistoryJumpTarget | null>(null)
  const [, requestCommit] = useReducer((count: number) => count + 1, 0)
  const controllerRef = useRef<AbortController | null>(null)
  const committedRef = useRef({
    step,
    holdHistory,
    loadEarlier,
    readCurrent,
    catchUp,
    oldestSequence
  })
  const commitWaitersRef = useRef(new Set<() => void>())

  // Read committed state; in-progress renders may be discarded.
  useLayoutEffect(() => {
    committedRef.current = {
      step,
      holdHistory,
      loadEarlier,
      readCurrent,
      catchUp,
      oldestSequence
    }
    const waiters = [...commitWaitersRef.current]
    commitWaitersRef.current.clear()
    for (const resolve of waiters) {
      resolve()
    }
  })

  const nextCommit = useCallback((signal: AbortSignal, force = true): Promise<void> => {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        commitWaitersRef.current.delete(done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      commitWaitersRef.current.add(done)
      signal.addEventListener('abort', done)
      // A page may have rendered before resolving. Catch-up waits for the reader's own commit.
      if (force) {
        requestCommit()
      }
    })
  }, [])

  const run = useCallback(
    async (
      target: NativeChatHistoryJumpTarget,
      signal: AbortSignal
    ): Promise<HistoryJumpResult> => {
      const budget = target.kind === 'item' ? target.budget : undefined
      let retryAfterActivation =
        target.kind === 'subagent' ||
        target.kind === 'bot-question' ||
        (target.kind === 'item' && !budget)
      let unfolded = false
      let pages = 0
      for (;;) {
        if (signal.aborted) {
          return 'aborted'
        }
        const next = committedRef.current.step(target)
        if (next === 'landed') {
          return 'landed'
        }
        if (next === 'unfolding') {
          if (unfolded) {
            return 'missing'
          }
          unfolded = true
          await nextCommit(signal)
          continue
        }
        // A linked message may be newer than the warm tail, even when older history is exhausted.
        if (
          (target.kind === 'bot-question' || (target.kind === 'item' && !budget)) &&
          committedRef.current.readCurrent === false
        ) {
          await nextCommit(signal, false)
          continue
        }
        if (next === 'stop') {
          return 'missing'
        }
        if (
          pages >= NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES ||
          (budget !== undefined && budget.pages <= 0)
        ) {
          return 'budget-exhausted'
        }
        // Paging a return starts on its own must not draw older rows ahead of the newest ones.
        if ((budget || target.kind === 'subagent') && committedRef.current.catchUp === 'waiting') {
          const { oldestSequence: seen } = committedRef.current
          do {
            await nextCommit(signal, false)
          } while (
            !signal.aborted &&
            committedRef.current.catchUp === 'waiting' &&
            committedRef.current.oldestSequence >= seen
          )
          continue
        }
        if (budget) {
          budget.pages -= 1
        }
        committedRef.current.holdHistory()
        const result = await committedRef.current.loadEarlier()
        if (signal.aborted) {
          return 'aborted'
        }
        // Warm links can page before the parent activates the reader. Bookmarks own their retries.
        if (result === 'superseded' && retryAfterActivation) {
          retryAfterActivation = false
          await nextCommit(signal)
          continue
        }
        if (result === 'superseded' && budget) {
          // Nothing was read; the retry gets the page back.
          budget.pages += 1
        }
        if (result === 'exhausted') {
          return 'missing'
        }
        if (result !== 'applied') {
          // A sliding anchor can stall a page while older history still exists.
          return result === 'unchanged' ? 'failed' : result
        }
        pages += 1
        await nextCommit(signal)
      }
    },
    [nextCommit]
  )

  const abort = useCallback(() => {
    const controller = controllerRef.current
    if (!controller) {
      return
    }
    controllerRef.current = null
    controller.abort()
    setPending(null)
  }, [])

  // The latest pick wins; a page the previous jump started is joined, not repeated.
  const start = useCallback(
    (target: NativeChatHistoryJumpTarget, settled?: (result: HistoryJumpResult) => void) => {
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      setPending(target)
      void run(target, controller.signal)
        .catch((): HistoryJumpResult => (controller.signal.aborted ? 'aborted' : 'failed'))
        .then((result) => {
          settled?.(result)
          if (controllerRef.current === controller) {
            controllerRef.current = null
            setPending(null)
          }
        })
    },
    [run]
  )

  useLayoutEffect(() => abort, [abort, sessionKey, isVisible])

  return { pending, start, abort }
}
