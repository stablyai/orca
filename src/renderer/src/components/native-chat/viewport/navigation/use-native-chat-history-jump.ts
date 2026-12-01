// Page until the target renders, checking committed state after each page; stop on no progress, omission, page bound or aborted navigation.

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { LoadNativeChatOlderHistory } from '../history/native-chat-pagination'

/** Bound runaway paging beyond any expected session size. */
export const NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES = 1000

/** A rail pick, or the subagent a view shows, whose spawn may sit in older history. */
export type NativeChatHistoryJumpTarget =
  | { kind: 'rail'; id: string }
  /** `budget` counts down the older pages it may read, shared by every try; spent, it is `missing`. */
  | { kind: 'item'; id: string; offset?: number; budget?: { pages: number } }
  /** A find match's message: materializes a bounded window around its sequence when off-screen. */
  | { kind: 'find'; id: string; sequence?: number }
  | { kind: 'subagent'; agentId: string }

/** What the committed transcript can do for a target now; `failed` means a page could not load, so a retry may reach it. */
export type HistoryJumpResult = 'landed' | 'missing' | 'failed' | 'aborted' | 'superseded'

export type NativeChatHistoryJumpStep = (
  target: NativeChatHistoryJumpTarget
) => 'landed' | 'page' | 'render' | 'stop'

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
  isVisible,
  loadEarlier
}: {
  step: NativeChatHistoryJumpStep
  /** A change abandons the jump: its target belongs to the previous session. */
  sessionKey: string
  /** Hiding the pane abandons the jump too: a hidden lane stops reading, so a page never lands. */
  isVisible: boolean
  loadEarlier: LoadNativeChatOlderHistory
}): {
  pending: NativeChatHistoryJumpTarget | null
  start: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => () => void
  abort: () => void
} {
  const [pending, setPending] = useState<NativeChatHistoryJumpTarget | null>(null)
  const [, requestCommit] = useReducer((count: number) => count + 1, 0)
  const controllerRef = useRef<AbortController | null>(null)
  const committedRef = useRef({ step, loadEarlier })
  const commitWaitersRef = useRef(new Set<() => void>())

  // Read committed state; in-progress renders may be discarded.
  useLayoutEffect(() => {
    committedRef.current = { step, loadEarlier }
    const waiters = [...commitWaitersRef.current]
    commitWaitersRef.current.clear()
    for (const resolve of waiters) {
      resolve()
    }
  })

  // Force a commit because the page may have rendered before resolving, with no further render scheduled.
  const nextCommit = useCallback((signal: AbortSignal): Promise<void> => {
    return new Promise<void>((resolve) => {
      const done = (): void => {
        commitWaitersRef.current.delete(done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      commitWaitersRef.current.add(done)
      signal.addEventListener('abort', done)
      requestCommit()
    })
  }, [])

  const run = useCallback(
    async (
      target: NativeChatHistoryJumpTarget,
      signal: AbortSignal
    ): Promise<HistoryJumpResult> => {
      if (target.kind === 'find') {
        let next = committedRef.current.step(target)
        if (next === 'page') {
          const result = await committedRef.current.loadEarlier({
            entryId: target.id,
            ...(target.sequence !== undefined ? { sequence: target.sequence } : {}),
            signal
          })
          if (signal.aborted) {
            return 'aborted'
          }
          if (result !== 'applied') {
            return result === 'superseded' || result === 'failed' ? result : 'missing'
          }
          await nextCommit(signal)
          if (signal.aborted) {
            return 'aborted'
          }
          next = committedRef.current.step(target)
        }
        if (next === 'render') {
          await nextCommit(signal)
          if (signal.aborted) {
            return 'aborted'
          }
          next = committedRef.current.step(target)
        }
        return next === 'landed' ? 'landed' : 'missing'
      }
      const budget = target.kind === 'item' ? target.budget : undefined
      for (let pages = 0; ; pages += 1) {
        if (signal.aborted) {
          return 'aborted'
        }
        const next = committedRef.current.step(target)
        if (next === 'landed') {
          return 'landed'
        }
        if (
          next === 'stop' ||
          pages >= NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES ||
          (budget !== undefined && budget.pages <= 0)
        ) {
          return 'missing'
        }
        if (budget) {
          budget.pages -= 1
        }
        const result = await committedRef.current.loadEarlier(
          (target.kind === 'item' || target.kind === 'rail') && pages === 0
            ? { entryId: target.id, returnToLive: true, signal }
            : undefined
        )
        if (signal.aborted) {
          return 'aborted'
        }
        if (result === 'superseded' && budget) {
          // Nothing was read; the retry gets the page back.
          budget.pages += 1
        }
        if (result === 'superseded' || result === 'failed') {
          return result
        }
        if (result !== 'applied') {
          return 'missing'
        }
        await nextCommit(signal)
        if (signal.aborted) {
          return 'aborted'
        }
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
      return () => {
        if (controllerRef.current === controller) {
          abort()
        }
      }
    },
    [abort, run]
  )

  useEffect(() => abort, [abort, sessionKey, isVisible])

  return { pending, start, abort }
}
