import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  ClaimResult,
  WindowDropPoint
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { currentWindowKey } from './window-ownership-client'

type DropResult = ClaimResult | boolean | undefined

/** Consume an outside release synchronously, before a stale local drop preview can commit. */
export function dropOutsideWindow(
  event: PointerEvent,
  move: (target: string | null, point: WindowDropPoint) => Promise<DropResult> | undefined
): boolean {
  const resolve = window.api?.ownership?.dropTarget
  if (
    !resolve ||
    event.pointerType === 'touch' ||
    (event.clientX >= 0 &&
      event.clientX < window.innerWidth &&
      event.clientY >= 0 &&
      event.clientY < window.innerHeight)
  ) {
    return false
  }
  const failed = (): void => {
    toast.error(translate('tabWindow.failed', 'Could not move to that window.'))
  }
  const point = { x: event.screenX, y: event.screenY }
  void resolve(point.x, point.y)
    .then((target) => (target === currentWindowKey() ? undefined : move(target, point)))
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
