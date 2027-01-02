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

function collectObservedElements(node: HTMLElement): {
  resizeTargets: Set<Element>
  ancestors: Set<Element>
} {
  const resizeTargets = new Set<Element>([node])
  const ancestors = new Set<Element>()
  let current: Element | null = node
  while (current) {
    ancestors.add(current)
    let sibling = current.previousElementSibling
    while (sibling) {
      resizeTargets.add(sibling)
      sibling = sibling.previousElementSibling
    }
    const parent: Element | null = current.parentElement
    if (!parent || parent === document.documentElement) {
      break
    }
    resizeTargets.add(parent)
    current = parent
  }
  return { resizeTargets, ancestors }
}

function attachTopBarNotchObservers(
  node: HTMLElement,
  resizeObserver: ResizeObserver,
  mutationObserver: MutationObserver
): Set<Element> {
  resizeObserver.disconnect()
  mutationObserver.disconnect()
  const { resizeTargets, ancestors } = collectObservedElements(node)
  for (const target of resizeTargets) {
    resizeObserver.observe(target)
  }
  // Watch ancestors and preceding siblings for position-only style/class/childList shifts without polling.
  for (const target of ancestors) {
    mutationObserver.observe(target, {
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden'],
      childList: target !== node
    })
  }
  for (const target of resizeTargets) {
    if (!ancestors.has(target)) {
      mutationObserver.observe(target, {
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden']
      })
    }
  }
  return ancestors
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
      const zoomFactor = readCurrentZoomFactor()
      const cutoutHeightCss = notchCutout.height / zoomFactor
      if (rect.top >= cutoutHeightCss || rect.bottom <= 0) {
        setPlan((prev) => (prev.mode === 'none' ? prev : NO_TOP_BAR_NOTCH_PLAN))
        return
      }
      const next = computeTopBarNotchPlan(rect.left, rect.width, notchCutout, zoomFactor)
      setPlan((prev) => (topBarNotchPlansEqual(prev, next) ? prev : next))
    }

    const resizeObserver = new ResizeObserver(measure)
    let observedAncestors = new Set<Element>()
    const mutationObserver = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'childList')) {
        observedAncestors = attachTopBarNotchObservers(node, resizeObserver, mutationObserver)
      }
      measure()
    })

    const onTransitionOrAnimationEnd = (event: Event): void => {
      if (event.target instanceof Element && observedAncestors.has(event.target)) {
        measure()
      }
    }

    observedAncestors = attachTopBarNotchObservers(node, resizeObserver, mutationObserver)
    measure()
    window.addEventListener('resize', measure)
    document.addEventListener('transitionend', onTransitionOrAnimationEnd, true)
    document.addEventListener('animationend', onTransitionOrAnimationEnd, true)
    return () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('resize', measure)
      document.removeEventListener('transitionend', onTransitionOrAnimationEnd, true)
      document.removeEventListener('animationend', onTransitionOrAnimationEnd, true)
    }
  }, [active, notchCutout, rowRef])

  return active ? plan : NO_TOP_BAR_NOTCH_PLAN
}
