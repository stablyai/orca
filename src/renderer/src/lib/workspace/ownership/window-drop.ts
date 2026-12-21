import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { WindowClaim } from '../../../../../shared/window-ownership/window-claims'
import type {
  ClaimResult,
  WindowDropPoint,
  WindowMoveAction
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  claimWindowItems,
  currentWindowKey,
  planWindowMoveFromSnapshot,
  releaseWindowItemsToTarget,
  releaseWindowItemToTarget,
  type WindowMoveDestinationsOptions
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

/** Plan and execute a window drop for one or more claims; returns undefined if any claim is refused. */
export function dispatchWindowDropClaims<T extends Exclude<WindowClaim, { kind: 'group' }>>(
  claims: readonly T[],
  target: string | null,
  dropPoint: WindowDropPoint,
  options?: {
    readonly planOptions?: (claim: T) => WindowMoveDestinationsOptions
    readonly onSuccess?: () => void
  }
): Promise<ClaimResult> | undefined {
  if (claims.length === 0) {
    return undefined
  }
  const sourceWindowKey = currentWindowKey()
  const planned: WindowMoveAction[] = []
  for (const claim of claims) {
    const action = planWindowMoveFromSnapshot(claim, target, {
      ...options?.planOptions?.(claim),
      sourceWindowKey
    })
    if (action.action === 'refuse') {
      return undefined
    }
    planned.push(action)
  }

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
