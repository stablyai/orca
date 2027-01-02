import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { forceLayoutReflow } from '@/lib/overlay-interaction/force-layout-reflow'

/** As many lines as the `line-clamp-8` class shows. */
const CLAMP_LINES = 8

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Whether a prompt is too long for its clamp, and its animated change between clamped and full height. */
export function useExpandablePrompt() {
  const expandedRef = useRef(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const clampedHeightRef = useRef<number | null>(null)
  const pendingFromHeightRef = useRef<number | null>(null)
  const [promptElement, setPromptElement] = useState<HTMLParagraphElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [collapsing, setCollapsing] = useState(false)
  const [overflows, setOverflows] = useState(false)

  const measureOverflow = useCallback((element: HTMLParagraphElement) => {
    const nextOverflows = element.scrollHeight > element.clientHeight + 1
    if (element.clientHeight > 0) {
      clampedHeightRef.current = element.clientHeight
    }
    if (!nextOverflows && document.activeElement === toggleRef.current) {
      element.focus({ preventScroll: true })
    }
    setOverflows((current) => (current === nextOverflows ? current : nextOverflows))
  }, [])

  // Pre-paint measurement so "Show more" never pops in after first paint.
  useLayoutEffect(() => {
    if (!promptElement || expanded || collapsing) {
      return
    }

    const updateOverflow = () => {
      if (!expandedRef.current) {
        measureOverflow(promptElement)
      }
    }
    updateOverflow()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateOverflow)
      return () => window.removeEventListener('resize', updateOverflow)
    }

    const observer = new ResizeObserver(updateOverflow)
    observer.observe(promptElement)
    return () => observer.disconnect()
  }, [collapsing, expanded, measureOverflow, promptElement])

  useLayoutEffect(() => {
    const fromHeight = pendingFromHeightRef.current
    const body = bodyRef.current
    if (fromHeight === null || !body || !promptElement) {
      return
    }
    pendingFromHeightRef.current = null

    const lineHeight = Number.parseFloat(getComputedStyle(promptElement).lineHeight) || 22.75
    const fallbackClamped = Math.round(lineHeight * CLAMP_LINES)
    const toHeight = expanded
      ? promptElement.scrollHeight
      : (clampedHeightRef.current ?? fallbackClamped)

    if (
      prefersReducedMotion() ||
      fromHeight <= 0 ||
      toHeight <= 0 ||
      Math.abs(fromHeight - toHeight) < 1
    ) {
      body.style.height = ''
      body.style.transition = ''
      if (!expanded) {
        setCollapsing(false)
      }
      return
    }

    body.style.transition = 'none'
    body.style.height = `${fromHeight}px`
    // Commit starting height before transitioning to target height.
    forceLayoutReflow(body)
    body.style.transition = `height ${expanded ? '200ms' : '180ms'} ease-out`
    body.style.height = `${toHeight}px`

    const finish = (): void => {
      body.style.height = ''
      body.style.transition = ''
      if (!expanded) {
        setCollapsing(false)
      }
    }

    const onTransitionEnd = (event: TransitionEvent): void => {
      if (event.target === body && event.propertyName === 'height') {
        finish()
      }
    }
    body.addEventListener('transitionend', onTransitionEnd)
    const timer = window.setTimeout(finish, expanded ? 230 : 210)
    return () => {
      body.removeEventListener('transitionend', onTransitionEnd)
      window.clearTimeout(timer)
    }
  }, [expanded, promptElement])

  const toggleExpanded = (): void => {
    const nextExpanded = !expanded
    const currentHeight = bodyRef.current?.getBoundingClientRect().height ?? 0
    const willAnimate = currentHeight > 0 && !prefersReducedMotion()
    if (willAnimate) {
      pendingFromHeightRef.current = currentHeight
    }
    expandedRef.current = nextExpanded
    setCollapsing(!nextExpanded && willAnimate)
    setExpanded(nextExpanded)
  }

  return {
    bodyRef,
    toggleRef,
    setPromptElement,
    expanded,
    /** Not while it still shrinks: clamping the text first would make it jump. */
    clamped: !expanded && !collapsing,
    overflows,
    toggleExpanded
  }
}
