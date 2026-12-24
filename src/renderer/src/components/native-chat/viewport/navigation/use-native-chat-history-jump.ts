// Page until the target renders, checking committed state after each page; stop on no progress, omission, page bound or aborted navigation.

import { useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import type { NativeChatRailJumpSettleReason } from './use-native-chat-rail-jump-landing'

/** Bound runaway paging beyond any expected session size. */
export const NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES = 1000

/** A rail pick, or the subagent a view shows, whose spawn may sit in older history. */
export type NativeChatHistoryJumpTarget =
  | { kind: 'rail'; id: string }
  /** `budget` counts down the older pages it may read, shared by every try; spent, it is `budget-exhausted`. */
  | {
      kind: 'item'
      id: string
      offset?: number
      sequence?: number
      budget?: { pages: number }
      highlight?: true
      requireDrawnMessage?: boolean
      /** Confirmed once the viewport actually scrolls to (or abandons) this item. */
      onLanding?: (landed: boolean, reason?: NativeChatRailJumpSettleReason) => void
      /** Receives a scoped canceller for the rail jump queued for this item. */
      onRailJump?: (cancel: () => boolean) => void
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
) => 'landed' | 'page' | 'stop'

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
  isVisible,
  loadEarlier
}: {
  step: NativeChatHistoryJumpStep
  /** A change abandons the jump: its target belongs to the previous session. */
  sessionKey: string
  readCurrent?: boolean
  /** Hiding the pane abandons the jump too: a hidden lane stops reading, so a page never lands. */
  isVisible: boolean
  loadEarlier: () => Promise<NativeChatOlderPageResult>
}): {
  pending: NativeChatHistoryJumpTarget | null
  start: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => () => boolean
  abort: () => void
} {
  const [pending, setPending] = useState<NativeChatHistoryJumpTarget | null>(null)
  const [, requestCommit] = useReducer((count: number) => count + 1, 0)
  const controllerRef = useRef<AbortController | null>(null)
  const committedRef = useRef({ step, loadEarlier, readCurrent })
  const commitWaitersRef = useRef(new Set<() => void>())

  // Read committed state; in-progress renders may be discarded.
  useLayoutEffect(() => {
    committedRef.current = { step, loadEarlier, readCurrent }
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
      let retryAfterActivation = target.kind === 'subagent' || (target.kind === 'item' && !budget)
      let pages = 0
      for (;;) {
        if (signal.aborted) {
          return 'aborted'
        }
        const next = committedRef.current.step(target)
        if (next === 'landed') {
          return 'landed'
        }
        // A linked message may be newer than the warm tail, even when older history is exhausted.
        if (target.kind === 'item' && !budget && committedRef.current.readCurrent === false) {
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
        if (budget) {
          budget.pages -= 1
        }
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
    (
      target: NativeChatHistoryJumpTarget,
      settled?: (result: HistoryJumpResult) => void
    ): (() => boolean) => {
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      setPending(target)
      let done = false
      const finish = (result: HistoryJumpResult): void => {
        if (done) {
          return
        }
        done = true
        settled?.(result)
        if (controllerRef.current === controller) {
          controllerRef.current = null
          setPending(null)
        }
      }
      controller.signal.addEventListener('abort', () => queueMicrotask(() => finish('aborted')), {
        once: true
      })
      void run(target, controller.signal)
        .catch((): HistoryJumpResult => (controller.signal.aborted ? 'aborted' : 'failed'))
        .then(finish)
      return () => {
        if (controllerRef.current !== controller) {
          return false
        }
        controllerRef.current = null
        controller.abort()
        setPending(null)
        return true
      }
    },
    [run]
  )

  useLayoutEffect(() => abort, [abort, sessionKey, isVisible])

  return { pending, start, abort }
}
