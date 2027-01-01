import { useLayoutEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  computeTopBarNotchPlan,
  NO_TOP_BAR_NOTCH_PLAN,
  topBarNotchPlansEqual,
  type TopBarNotchPlan
} from '#shared/ui-chrome/window-notch-cutout'

function readCurrentZoomFactor(): number {
  const level = window.api?.ui?.getZoomLevel?.()
  if (typeof level !== 'number' || !Number.isFinite(level)) {
    return 1
  }
  return 1.2 ** level
}

/**
 * Computes a notch-avoidance layout plan for a top-edge bar.
 * When no notch cutout is active (default / non-notch / native fullscreen), attaches zero observers.
 */
export function useTopBarNotchPlan(
  rowRef: React.RefObject<HTMLDivElement | null>,
  enabled: boolean
): TopBarNotchPlan {
  const notchCutout = useAppStoreKey('notchCutout')
  const active = enabled && notchCutout !== null
  const [plan, setPlan] = useState<TopBarNotchPlan>(NO_TOP_BAR_NOTCH_PLAN)

  useLayoutEffect(() => {
    if (!active || !notchCutout) {
      setPlan((prev) => (prev.mode === 'none' ? prev : NO_TOP_BAR_NOTCH_PLAN))
      return
    }
    const node = rowRef.current
    if (!node) {
      return
    }
    const measure = (): void => {
      const rect = node.getBoundingClientRect()
      const next = computeTopBarNotchPlan(
        rect.left,
        rect.width,
        notchCutout,
        readCurrentZoomFactor()
      )
      setPlan((prev) => (topBarNotchPlansEqual(prev, next) ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [active, notchCutout, rowRef])

  return active ? plan : NO_TOP_BAR_NOTCH_PLAN
}
