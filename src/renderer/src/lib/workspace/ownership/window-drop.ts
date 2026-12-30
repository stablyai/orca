import { useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  ClaimResult,
  WindowDropHighlightItem,
  WindowDropHighlightRequest,
  WindowDropLabel,
  WindowDropPoint,
  WindowMoveRefusalReason
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { SidebarDragPreview } from '@/lib/dom/worktree-sidebar-pointer-drag-dom'
import { isLeavingList, openFloatingDragRow, type FloatingDragRow } from './floating-drag-row'
import { endWindowDrag, noteWindowDragLeft, takeWindowDrag } from './window-drag-log'
import {
  startWindowDrop,
  untilOwnedElsewhere,
  type DropPointerEvent,
  type WindowDrop
} from './window-drop-answer'
import {
  claimWindowItems,
  currentWindowKey,
  planWindowMovesFromSnapshot,
  releaseWindowItemsToTarget,
  releaseWindowItemToTarget
} from './window-ownership-client'

type DropResult = ClaimResult | boolean | undefined
type DropRefusal = { readonly refused: WindowMoveRefusalReason | 'nothing_to_move' }

// A reorder may slip a little past the edge; the floating copy is dimmed while it would go back.
export const WINDOW_DROP_DETACH_MARGIN_PX = 12

export type WindowDropReleaseDecision = 'local' | 'cancel' | 'transfer'

export function classifyWindowDropRelease(args: {
  readonly clientX: number
  readonly clientY: number
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly marginPx?: number
}): WindowDropReleaseDecision {
  const { clientX, clientY, viewportWidth, viewportHeight } = args
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return 'cancel'
  }
  if (clientX >= 0 && clientX < viewportWidth && clientY >= 0 && clientY < viewportHeight) {
    return 'local'
  }
  const margin = args.marginPx ?? WINDOW_DROP_DETACH_MARGIN_PX
  if (
    clientX <= -margin ||
    clientX >= viewportWidth + margin ||
    clientY <= -margin ||
    clientY >= viewportHeight + margin
  ) {
    return 'transfer'
  }
  return 'cancel'
}

/** Whether a release here belongs to another window, or to none, rather than to this one. */
export function isOutsideDropWindow(clientX: number, clientY: number): boolean {
  const { innerWidth: viewportWidth, innerHeight: viewportHeight } = window
  return (
    Boolean(window.api?.ownership?.dropTarget) &&
    classifyWindowDropRelease({ clientX, clientY, viewportWidth, viewportHeight }) !== 'local'
  )
}

export type WindowDropHighlightSource = {
  readonly deps: readonly unknown[]
  readonly build: () => Pick<WindowDropHighlightRequest, 'items' | 'label'> | null
}

export type WindowDropPayload = {
  readonly items: readonly WindowDropHighlightItem[]
  readonly label?: WindowDropLabel
}

export type WindowDropHighlightTracker = {
  /** Without a source the pointer is inside: only a floating row already open still follows it. */
  update: (
    event: DropPointerEvent,
    source: WindowDropHighlightSource | null,
    lifted?: SidebarDragPreview
  ) => void
  /** The page moved its row for nesting without the pointer moving. */
  nestingChanged: () => void
  /** Ends the drag; a drop still being answered keeps its floating row until then. */
  clear: (drop?: WindowDrop) => void
}

function sameDeps(a: readonly unknown[] | null, b: readonly unknown[]): boolean {
  return (
    a !== null && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  )
}

function dragKind(items: WindowDropHighlightRequest['items']): { kind?: string } {
  return items ? { kind: 'workspaceKey' in items ? 'tab' : items[0]?.claim.kind } : {}
}

type DropPlace = Pick<WindowDropHighlightRequest, 'x' | 'y' | 'detaches'>

/** Frame-throttled hover tracker that caches dragged items across frames and sends coordinate-only moves. */
export function createWindowDropHighlightTracker(): WindowDropHighlightTracker {
  let frameId: number | null = null
  let pending: {
    readonly at: DropPlace
    readonly source: WindowDropHighlightSource
  } | null = null
  let lastSent: DropPlace | null = null
  let cachedDeps: readonly unknown[] | null = null
  let floatingRow: FloatingDragRow | null = null

  const clear = (): void => {
    if (frameId !== null) {
      window.cancelAnimationFrame(frameId)
      frameId = null
    }
    pending = null
    cachedDeps = null
    if (lastSent) {
      lastSent = null
      window.api?.ownership?.updateDropHighlight?.(null)
    }
  }

  const flush = (): void => {
    frameId = null
    const current = pending
    pending = null
    const updateDropHighlight = window.api?.ownership?.updateDropHighlight
    if (!current || !updateDropHighlight) {
      lastSent = null
      return
    }
    if (!sameDeps(cachedDeps, current.source.deps)) {
      // Nothing to move is refused everywhere, and said so.
      const payload = current.source.build() ?? { items: [] }
      noteWindowDragLeft(dragKind(payload.items))
      cachedDeps = current.source.deps
      lastSent = current.at
      updateDropHighlight({ ...current.at, ...payload })
      return
    }
    if (lastSent?.x === current.at.x && lastSent.y === current.at.y) {
      return
    }
    lastSent = current.at
    updateDropHighlight(current.at)
  }

  return {
    update: (event, source, lifted) => {
      if (!window.api?.ownership?.updateDropHighlight || event.pointerType === 'touch') {
        return
      }
      const rowApi = window.api.ownership.floatingRow
      if (floatingRow) {
        floatingRow.move(event)
      } else if (rowApi && lifted && isLeavingList(event, lifted)) {
        floatingRow = openFloatingDragRow(event, lifted, rowApi)
      }
      const decision = classifyWindowDropRelease({
        clientX: event.clientX,
        clientY: event.clientY,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      })
      if (
        !source ||
        decision === 'local' ||
        !Number.isFinite(event.screenX) ||
        !Number.isFinite(event.screenY)
      ) {
        clear()
        return
      }
      noteWindowDragLeft()
      const at = { x: event.screenX, y: event.screenY, detaches: decision === 'transfer' }
      pending = { at, source }
      if (frameId === null) {
        frameId = window.requestAnimationFrame(flush)
      }
    },
    nestingChanged: () => floatingRow?.nestingChanged(),
    clear: (drop) => {
      if (!drop) {
        endWindowDrag('cancelled')
      }
      floatingRow?.close(drop)
      floatingRow = null
      clear()
    }
  }
}

/** Lazy per-hook tracker that allocates only on first drag and clears on real unmount. */
export function useWindowDropHighlightTracker(): WindowDropHighlightTracker {
  const trackerRef = useRef<WindowDropHighlightTracker | null>(null)
  useEffect(() => () => trackerRef.current?.clear(), [])
  return useMemo(
    () => ({
      update: (event, source, lifted) => {
        if (!trackerRef.current) {
          trackerRef.current = createWindowDropHighlightTracker()
        }
        trackerRef.current.update(event, source, lifted)
      },
      nestingChanged: () => trackerRef.current?.nestingChanged(),
      clear: (drop) => trackerRef.current?.clear(drop)
    }),
    []
  )
}

/**
 * Plan and execute a window drop for one or more items; says why if any item is refused.
 * With a deadline, also waits until then for this window's list to show the move.
 * With `select: false`, an open window keeps showing the workspace it has.
 */
export function dispatchWindowDropClaims(
  items: readonly WindowDropHighlightItem[],
  target: string | null,
  dropPoint: WindowDropPoint,
  options?: { onSuccess?: () => void; deadline?: AbortSignal; select?: boolean }
): Promise<ClaimResult> | DropRefusal {
  if (items.length === 0) {
    return { refused: 'nothing_to_move' }
  }
  const sourceWindowKey = currentWindowKey()
  const planned = planWindowMovesFromSnapshot(items, target, sourceWindowKey)
  const refusal = planned.find((action) => action.action === 'refuse')
  if (refusal) {
    return { refused: refusal.reason }
  }

  const claims = items.map((item) => item.claim)
  const from = { sourceWindowKey, select: options?.select }
  const move =
    target === null
      ? claimWindowItems(claims, 'new-window', { dropPoint, sourceWindowKey })
      : planned.every((action) => action.action === 'release')
        ? claims.length === 1 && planned[0].action === 'release'
          ? releaseWindowItemToTarget(planned[0].releaseWindowKey, claims[0], {
              targetWindowKey: target,
              ...from,
              sourceWindowKey: planned[0].releaseWindowKey
            })
          : releaseWindowItemsToTarget(claims, { targetWindowKey: target, ...from })
        : claimWindowItems(claims, { windowKey: target }, { dropPoint, ...from })

  return move.then(async (result) => {
    if (result.ok) {
      options?.onSuccess?.()
      if (options?.deadline) {
        await untilOwnedElsewhere(claims, sourceWindowKey, options.deadline)
      }
    }
    return result
  })
}

/** Consume an outside release synchronously, before a stale local drop preview can commit. */
export function dropOutsideWindow(
  event: PointerEvent,
  move: (
    target: string | null,
    point: WindowDropPoint,
    deadline: AbortSignal
  ) => Promise<DropResult> | DropRefusal | undefined,
  /** What the plan needs from the window it landed on. */
  ask?: (target: string, point: WindowDropPoint) => Promise<void>
): false | WindowDrop {
  const resolve = window.api?.ownership?.dropTarget
  if (!resolve || event.pointerType === 'touch') {
    return false
  }
  const decision = classifyWindowDropRelease({
    clientX: event.clientX,
    clientY: event.clientY,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight
  })
  if (decision === 'local') {
    endWindowDrag('inside')
    return false
  }
  const point = { x: event.screenX, y: event.screenY }
  const placed = [event.clientX, event.clientY, point.x, point.y].every(Number.isFinite)
  const outsidePx = Math.max(
    -event.clientX,
    -event.clientY,
    event.clientX - window.innerWidth,
    event.clientY - window.innerHeight
  )
  const ended = takeWindowDrag(Math.round(outsidePx))
  const failed = (reason: string) => {
    ended(reason)
    toast.error(translate('tabWindow.failed', 'Could not move to that window.'))
  }
  return startWindowDrop(event, async (deadline, onSent) => {
    deadline.addEventListener('abort', () => ended('no_answer'), { once: true })
    try {
      const target = placed ? await resolve(point.x, point.y) : currentWindowKey()
      // Inside the edge margin, only transfer if the release landed on another Orca window.
      if (target === currentWindowKey() || (decision === 'cancel' && target === null)) {
        ended(target === null ? 'inside_margin' : 'own_or_unclear_window')
        return
      }
      if (target !== null) {
        await ask?.(target, point)
      }
      // The rows are already back in the list, so moving them now would come as a surprise.
      if (deadline.aborted) {
        failed('no_answer')
        return
      }
      const moving = move(target, point, deadline)
      if (!moving || 'refused' in moving) {
        ended(`refused:${moving?.refused ?? 'nothing_to_move'}`)
        return
      }
      onSent()
      const result = await moving
      const code = result && result !== true && !result.ok ? result.code : undefined
      if (result === false || (code && code !== 'commit_failed')) {
        failed(`failed:${code ?? 'move'}`)
        return
      }
      ended(code ? `failed:${code}` : target === null ? 'opened' : 'moved')
    } catch {
      failed('failed:error')
    }
  })
}
