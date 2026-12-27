import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { forceLayoutReflow } from '@/lib/overlay-interaction/force-layout-reflow'

const GLIDE = 'height 200ms cubic-bezier(0.4, 0, 0.2, 1)'

/** Keeps an element at least as tall while a machine answers, then glides once to its new height. */
export function useHeldHeight(
  bodyRef: RefObject<HTMLElement | null>,
  isLoading: boolean,
  /** Changes with whatever can change the settled height. */
  contentKey: string
): { holdNow: () => void } {
  const drawn = useRef<number | null>(null)
  const settled = useRef<number | null>(null)
  useLayoutEffect(
    () => () => {
      drawn.current = null
      settled.current = null
    },
    []
  )

  useLayoutEffect(() => {
    const body = bodyRef.current
    // Ends a glide still running.
    body?.style.removeProperty('transition')
    if (!body || isLoading) {
      return
    }
    const from = drawn.current
    drawn.current = null
    body.style.minHeight = ''
    const to = body.offsetHeight
    settled.current = to
    if (
      from !== null &&
      from !== to &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      body.style.height = `${from}px`
      forceLayoutReflow(body)
      body.style.transition = GLIDE
      body.style.height = ''
    }
  }, [bodyRef, isLoading, contentKey])

  // Why every render: each partial answer can grow the list, and only the last one may shrink it.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body || !isLoading) {
      return
    }
    const floor = drawn.current ?? settled.current
    body.style.minHeight = floor === null ? '' : `${floor}px`
    drawn.current = body.offsetHeight
  })

  const holdNow = useCallback(() => {
    drawn.current = bodyRef.current?.offsetHeight ?? null
  }, [bodyRef])
  return { holdNow }
}
