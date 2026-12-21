import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  ClaimResult,
  WindowDropHighlightItem,
  WindowDropPoint,
  WindowMoveAction
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  claimWindowItems,
  currentWindowKey,
  planWindowMoveFromSnapshot,
  releaseWindowItemsToTarget,
  releaseWindowItemToTarget
} from './window-ownership-client'

type DropResult = ClaimResult | boolean | undefined

// Require dragging past a row-height margin outside the viewport so edge overshoots cancel instead of detaching.
export const WINDOW_DROP_DETACH_MARGIN_PX = 36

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

type HighlightPointerEvent = Pick<
  PointerEvent,
  'pointerType' | 'clientX' | 'clientY' | 'screenX' | 'screenY'
>

export type WindowDropHighlightTracker = {
  update: (
    event: HighlightPointerEvent,
    getItems: () => readonly WindowDropHighlightItem[] | null
  ) => void
  clear: () => void
}

/** Frame-throttled hover tracker that asks main to highlight the target window during outside drags. */
export function createWindowDropHighlightTracker(): WindowDropHighlightTracker {
  let frameId: number | null = null
  let pending: {
    readonly x: number
    readonly y: number
    readonly getItems: () => readonly WindowDropHighlightItem[] | null
  } | null = null
  let lastSent: { readonly x: number; readonly y: number } | null = null

  const clear = (): void => {
    if (frameId !== null) {
      window.cancelAnimationFrame(frameId)
      frameId = null
    }
    pending = null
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
    if (lastSent?.x === current.x && lastSent.y === current.y) {
      return
    }
    const items = current.getItems()
    if (!items) {
      clear()
      return
    }
    lastSent = { x: current.x, y: current.y }
    updateDropHighlight({ x: current.x, y: current.y, items })
  }

  return {
    update: (event, getItems) => {
      if (!window.api?.ownership?.updateDropHighlight || event.pointerType === 'touch') {
        return
      }
      const decision = classifyWindowDropRelease({
        clientX: event.clientX,
        clientY: event.clientY,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      })
      if (
        decision === 'local' ||
        !Number.isFinite(event.screenX) ||
        !Number.isFinite(event.screenY)
      ) {
        clear()
        return
      }
      pending = { x: event.screenX, y: event.screenY, getItems }
      if (frameId === null) {
        frameId = window.requestAnimationFrame(flush)
      }
    },
    clear
  }
}

/** Plan and execute a window drop for one or more items; returns undefined if any item is refused. */
export function dispatchWindowDropClaims(
  items: readonly WindowDropHighlightItem[],
  target: string | null,
  dropPoint: WindowDropPoint,
  options?: { readonly onSuccess?: () => void }
): Promise<ClaimResult> | undefined {
  if (items.length === 0) {
    return undefined
  }
  const sourceWindowKey = currentWindowKey()
  const planned: WindowMoveAction[] = []
  for (const item of items) {
    const action = planWindowMoveFromSnapshot(item.claim, target, {
      ...item.availability,
      sourceWindowKey
    })
    if (action.action === 'refuse') {
      return undefined
    }
    planned.push(action)
  }

  const claims = items.map((item) => item.claim)
  const move =
    target === null
      ? claimWindowItems(claims, 'new-window', { dropPoint, sourceWindowKey })
      : planned.every((action) => action.action === 'release')
        ? claims.length === 1 && planned[0].action === 'release'
          ? releaseWindowItemToTarget(planned[0].releaseWindowKey, claims[0], {
              targetWindowKey: target,
              sourceWindowKey: planned[0].releaseWindowKey
            })
          : releaseWindowItemsToTarget(claims, { targetWindowKey: target, sourceWindowKey })
        : claimWindowItems(claims, { windowKey: target }, { dropPoint, sourceWindowKey })

  const onSuccess = options?.onSuccess
  return onSuccess
    ? move.then((result) => {
        if (result.ok) {
          onSuccess()
        }
        return result
      })
    : move
}

/** Consume an outside release synchronously, before a stale local drop preview can commit. */
export function dropOutsideWindow(
  event: PointerEvent,
  move: (target: string | null, point: WindowDropPoint) => Promise<DropResult> | undefined
): boolean {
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
    return false
  }
  const point = { x: event.screenX, y: event.screenY }
  if (
    !Number.isFinite(event.clientX) ||
    !Number.isFinite(event.clientY) ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y)
  ) {
    return true
  }
  const failed = (): void => {
    toast.error(translate('tabWindow.failed', 'Could not move to that window.'))
  }
  void resolve(point.x, point.y)
    .then((target) => {
      if (target === currentWindowKey()) {
        return undefined
      }
      // Inside the edge margin, only transfer if the release landed on another Orca window.
      if (decision === 'cancel' && target === null) {
        return undefined
      }
      return move(target, point)
    })
    .then((result) => {
      if (
        result === false ||
        (result && result !== true && !result.ok && result.code !== 'commit_failed')
      ) {
        failed()
      }
    })
    .catch(failed)
  return true
}
