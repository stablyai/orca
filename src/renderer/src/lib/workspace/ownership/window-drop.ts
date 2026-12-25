import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  ClaimResult,
  WindowDropPoint
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { currentWindowKey } from './window-ownership-client'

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
