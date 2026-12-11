// Page until the target renders, checking committed state after each page; stop on no progress, omission, page bound or aborted navigation.

import { useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'

/** Bound runaway paging beyond any expected session size. */
export const NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES = 1000

/** A bookmark restore's page allowance, kept with its bookmark so retries and remounts share it. */
export type NativeChatHistoryJumpBudget = {
  /** Charges one older page before it is read; false when none is left. */
  charge: () => boolean
  /** Returns the charge of a page that read nothing usable (failed or superseded). */
  refund: () => void
}

/** Finds only a row that is already loaded. */
export const NO_OLDER_PAGES: NativeChatHistoryJumpBudget = { charge: () => false, refund: () => {} }

/** A rail pick, or the subagent a view shows, whose spawn may sit in older history. */
export type NativeChatHistoryJumpTarget =
  | { kind: 'rail'; id: string }
  | {
      kind: 'item'
      id: string
      offset?: number
      /** A restore's allowance; spent, the target is `deferred`, not `missing`. */
      budget?: NativeChatHistoryJumpBudget
    }
  | { kind: 'subagent'; agentId: string }

/**
 * What the committed transcript can do for a target now; `failed` means a page could not load, so a retry may reach it;
 * `deferred` means a restore's allowance ran out, or a page made no progress, before the target loaded.
 */
export type HistoryJumpResult =
  | 'landed'
  | 'missing'
  | 'deferred'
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
  beforeBudgetedPage,
  sessionKey,
  isVisible,
  loadEarlier
}: {
  step: NativeChatHistoryJumpStep
  /** Runs just before a budgeted target's charged page is read: a restore holds history only when it reads. */
  beforeBudgetedPage?: () => void
  /** A change abandons the jump: its target belongs to the previous session. */
  sessionKey: string
  /** Hiding the pane abandons the jump too: a hidden lane stops reading, so a page never lands. */
  isVisible: boolean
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
  const committedRef = useRef({ step, beforeBudgetedPage, loadEarlier })
  const commitWaitersRef = useRef(new Set<() => void>())

  // Read committed state; in-progress renders may be discarded.
  useLayoutEffect(() => {
    committedRef.current = { step, beforeBudgetedPage, loadEarlier }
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
      const budget = target.kind === 'item' ? target.budget : undefined
      for (let pages = 0; ; pages += 1) {
        if (signal.aborted) {
          return 'aborted'
        }
        const next = committedRef.current.step(target)
        if (next === 'landed') {
          return 'landed'
        }
        if (next === 'stop' || pages >= NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES) {
          return 'missing'
        }
        if (budget) {
          if (!budget.charge()) {
            return 'deferred'
          }
          committedRef.current.beforeBudgetedPage?.()
        }
        let result: NativeChatOlderPageResult
        try {
          result = await committedRef.current.loadEarlier()
        } catch {
          result = 'failed'
        }
        if (budget && (result === 'failed' || result === 'superseded')) {
          // Nothing usable was read; the next try gets the page back, even if this run was aborted.
          budget.refund()
        }
        if (signal.aborted) {
          return 'aborted'
        }
        if (result === 'superseded' || result === 'failed') {
          return result
        }
        if (result === 'unchanged' && budget) {
          return 'deferred'
        }
        if (result !== 'applied') {
          return 'missing'
        }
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
