import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { cn } from '@/lib/class-names'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { scrollingTextCycleMs } from '../../../../shared/text/scrolling-text-timing'

type MarqueeStyle = CSSProperties & {
  '--orca-marquee-distance': string
  '--orca-marquee-duration': string
}

/** True when the one-line label is wider than the box showing it. */
export function isScrollingTextOverflowing(
  box: Pick<HTMLElement, 'clientWidth'>,
  track: Pick<HTMLElement, 'scrollWidth'>
): boolean {
  return track.scrollWidth > box.clientWidth + 1
}

/**
 * A single-line label that scrolls back and forth while it overflows its box, and stays a
 * truncated ellipsis when it fits or Reduce Motion is on. Standalone pills pass `always`; inside a
 * `[data-scrolling-text-scope]` row the scroll waits for the row's highlight, focus or hover.
 */
export function ScrollingText({
  children,
  className,
  textClassName,
  title,
  always = false
}: {
  children: ReactNode
  /** Classes for the clipping box; give it the width constraint (flex-1, max-w-*, w-full). */
  className?: string
  /** Classes for the text track itself, such as type and colour. */
  textClassName?: string
  /** Native title on the box for the full text. */
  title?: string
  /** Scroll whenever it overflows, instead of only while the surrounding row is highlighted. */
  always?: boolean
}): React.JSX.Element {
  const reducedMotion = usePrefersReducedMotion()
  const boxRef = useRef<HTMLSpanElement | null>(null)
  const trackRef = useRef<HTMLSpanElement | null>(null)
  const [overflow, setOverflow] = useState({ overflowing: false, distance: 0 })

  const measure = useCallback((): void => {
    const box = boxRef.current
    const track = trackRef.current
    if (!box || !track) {
      return
    }
    const overflowing = isScrollingTextOverflowing(box, track)
    const distance = overflowing ? track.scrollWidth - box.clientWidth : 0
    setOverflow((current) =>
      current.overflowing === overflowing && current.distance === distance
        ? current
        : { overflowing, distance }
    )
  }, [])

  useLayoutEffect(() => {
    const box = boxRef.current
    const track = trackRef.current
    if (!box || !track) {
      return undefined
    }
    measure()
    const stopBox = observeElementResize(box, measure)
    const stopTrack = observeElementResize(track, measure)
    return () => {
      stopBox()
      stopTrack()
    }
  }, [measure, children])

  const active = overflow.overflowing && overflow.distance > 0 && !reducedMotion
  const style: MarqueeStyle | undefined = active
    ? {
        '--orca-marquee-distance': `${overflow.distance}px`,
        '--orca-marquee-duration': `${scrollingTextCycleMs(overflow.distance)}ms`
      }
    : undefined

  return (
    <span
      ref={boxRef}
      data-scrolling-text={always ? 'always' : ''}
      data-scrolling={active ? 'true' : undefined}
      className={cn('block min-w-0 overflow-hidden', className)}
      title={title}
    >
      <span
        ref={trackRef}
        className={cn('block w-full truncate', active && 'orca-scrolling-text', textClassName)}
        style={style}
      >
        {children}
      </span>
    </span>
  )
}
