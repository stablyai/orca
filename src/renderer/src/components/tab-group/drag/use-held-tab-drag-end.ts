// Hold pointer-sensor drag-end until main's answering move frame flushes synchronously on SyncLane.

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { DragEndEvent } from '@dnd-kit/core'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { TabDragActivationSnapshot } from '../../../store/slices/tabs/tabs-slice-contract'
import type { TabGroupPanelGeometrySnapshot } from './tab-group-panel-split-target'
import type { TabDragItemData } from './tab-drag-data'
import { resolveSourceGroupRestoreOnDrop } from './tab-drag-preview-target'
import { tryHoldMainOwnedTabDragDrop } from './tab-drag-drop-commit'

/** Safety cap if main's RPC neither replies nor rejects and the user does not interrupt. */
const HELD_DRAG_END_SAFETY_CAP_MS = 10_000

export type SettledHeldTabDrop = {
  restoreSnapshot: boolean
  sourceRestore?: TabDragItemData
}

export type HoldTabDragEndHandler = (event: DragEndEvent, completeEnd: () => void) => boolean

type PendingHeldDrop = {
  handled: boolean
  restoreSnapshot: boolean
  sourceRestore?: TabDragItemData
  abort?: () => void
}

export function useHeldTabDragEnd({
  worktreeId,
  tabDragActiveRef,
  dragGeometryRef,
  preDragActivationSnapshotRef,
  releaseMissedEndFallback,
  releaseWebviewDragPassthrough
}: {
  worktreeId: string
  tabDragActiveRef: RefObject<boolean>
  dragGeometryRef: RefObject<TabGroupPanelGeometrySnapshot | null>
  preDragActivationSnapshotRef: RefObject<TabDragActivationSnapshot | null>
  releaseMissedEndFallback: () => void
  releaseWebviewDragPassthrough: () => void
}): {
  holdDragEnd: HoldTabDragEndHandler | undefined
  abortHeldDragEnd: () => void
  consumeHeldDragEnd: () => SettledHeldTabDrop | null
} {
  const pendingHeldDropRef = useRef<PendingHeldDrop | null>(null)

  const abortHeldDragEnd = useCallback(() => {
    pendingHeldDropRef.current?.abort?.()
    pendingHeldDropRef.current = null
  }, [])

  const consumeHeldDragEnd = useCallback((): SettledHeldTabDrop | null => {
    const pending = pendingHeldDropRef.current
    if (!pending?.handled) {
      return null
    }
    pendingHeldDropRef.current = null
    return {
      restoreSnapshot: pending.restoreSnapshot,
      sourceRestore: pending.sourceRestore
    }
  }, [])

  const holdDragEnd = useCallback<HoldTabDragEndHandler>(
    (event, completeEnd) => {
      if (!ORCA_LAYOUT_OWNER_IS_MAIN || !tabDragActiveRef.current) {
        return false
      }
      let settled = false
      let cleanupInterrupts = (): void => {}
      let heldResolved: { activeData: TabDragItemData; targetGroupId: string } | null = null
      const finishHeld = (restoreSnapshot: boolean, sourceRestore?: TabDragItemData): void => {
        if (settled) {
          return
        }
        settled = true
        cleanupInterrupts()
        pendingHeldDropRef.current = {
          handled: true,
          restoreSnapshot,
          sourceRestore
        }
        // Without cancelDrop, dnd-kit's onEnd runs synchronously; caller's flushSync keeps it on SyncLane.
        completeEnd()
      }
      const held = tryHoldMainOwnedTabDragDrop({
        event,
        worktreeId,
        dragGeometryRef,
        snapshot: preDragActivationSnapshotRef.current,
        onFrame: () => finishHeld(false),
        onSettled: (outcome, moveAsToday) => {
          flushSync(() => {
            if (outcome === 'asToday') {
              const moved = moveAsToday?.() ?? false
              const sourceRestore =
                moved && heldResolved
                  ? resolveSourceGroupRestoreOnDrop(
                      heldResolved.activeData,
                      heldResolved.targetGroupId,
                      false
                    )
                  : undefined
              finishHeld(!moved, sourceRestore)
              return
            }
            finishHeld(true)
          })
        }
      })
      if (!held) {
        return false
      }
      heldResolved = {
        activeData: held.resolved.activeData,
        targetGroupId: held.resolved.targetGroupId
      }
      // End gesture listeners now without React/store work so missed-end timers cannot race main's frame.
      tabDragActiveRef.current = false
      releaseMissedEndFallback()
      releaseWebviewDragPassthrough()

      const abort = (flushSynchronously: boolean): void => {
        if (settled) {
          return
        }
        held.cancelWait()
        if (flushSynchronously) {
          flushSync(() => finishHeld(true))
        } else {
          finishHeld(true)
        }
      }
      const abortOnInterrupt = (): void => abort(true)
      const abortWithoutFlushSync = (): void => abort(false)
      if (typeof window !== 'undefined') {
        const onKeydown = (keyEvent: KeyboardEvent): void => {
          if (keyEvent.code === 'Escape') {
            abort(true)
          }
        }
        const timer = window.setTimeout(abortOnInterrupt, HELD_DRAG_END_SAFETY_CAP_MS)
        window.addEventListener('pointerdown', abortOnInterrupt, { capture: true })
        window.addEventListener('blur', abortOnInterrupt)
        window.addEventListener('keydown', onKeydown, { capture: true })
        cleanupInterrupts = () => {
          window.clearTimeout(timer)
          window.removeEventListener('pointerdown', abortOnInterrupt, { capture: true })
          window.removeEventListener('blur', abortOnInterrupt)
          window.removeEventListener('keydown', onKeydown, { capture: true })
        }
      }
      if (!settled) {
        pendingHeldDropRef.current = {
          handled: false,
          restoreSnapshot: true,
          abort: abortWithoutFlushSync
        }
      }
      return true
    },
    [
      dragGeometryRef,
      preDragActivationSnapshotRef,
      releaseMissedEndFallback,
      releaseWebviewDragPassthrough,
      tabDragActiveRef,
      worktreeId
    ]
  )

  const holdDragEndRef = useRef<HoldTabDragEndHandler>(holdDragEnd)
  useLayoutEffect(() => {
    holdDragEndRef.current = holdDragEnd
  }, [holdDragEnd])

  const stableHoldDragEnd = useCallback<HoldTabDragEndHandler>(
    (event, completeEnd) => holdDragEndRef.current(event, completeEnd),
    []
  )

  return {
    holdDragEnd: ORCA_LAYOUT_OWNER_IS_MAIN ? stableHoldDragEnd : undefined,
    abortHeldDragEnd,
    consumeHeldDragEnd
  }
}
