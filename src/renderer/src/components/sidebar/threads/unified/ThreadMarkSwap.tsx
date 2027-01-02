import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import type { ThreadMark } from './thread-mark'

/** Fades a mark in when it replaces another. A row that scrolls into view shows its own at once. */
export function ThreadMarkSwap({
  mark,
  children
}: {
  mark: ThreadMark | undefined
  children: ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLSpanElement>(null)
  const shown = useRef(mark)
  useLayoutEffect(() => {
    if (shown.current === mark) {
      return
    }
    shown.current = mark
    if (!document.hidden && !readPrefersReducedMotion()) {
      box.current?.animate(
        [{ opacity: 0, transform: mark === 'unread' ? 'scale(0.6)' : 'none' }, { opacity: 1 }],
        { duration: 150, easing: 'ease-out' }
      )
    }
  }, [mark])
  return (
    <span ref={box} className="flex min-w-0 items-center gap-1">
      {children}
    </span>
  )
}
