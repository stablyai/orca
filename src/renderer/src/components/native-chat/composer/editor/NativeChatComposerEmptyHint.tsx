import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import { cn } from '@/lib/class-names'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import type { NativeChatComposerEmptyHintLines } from './use-native-chat-composer-empty-hint'

// Long enough to read a line, short enough that the box never looks stuck on one.
const DWELL_MS = 2600

/**
 * The empty message box's own hint, scrolling upward like closing credits: the line leaving goes
 * out the top, the next comes in from below. It takes no layout, so the caret and the controls row
 * stay put, and another hint or a draft replaces it the moment either needs the box.
 */
export function NativeChatComposerEmptyHint({
  prompt,
  shortcutHint
}: NativeChatComposerEmptyHintLines): React.JSX.Element {
  const reduceMotion = usePrefersReducedMotion()
  // The wrap is its own phase, so it costs an animation and not a dwell: both hints then hold
  // the box for the same time. A missed transitionend is covered by the next tick leaving wrap.
  const [phase, setPhase] = useState<'prompt' | 'shortcut' | 'wrap'>('prompt')
  const [heights, setHeights] = useState<readonly [number, number]>([0, 0])
  const firstRow = useRef<HTMLDivElement>(null)
  const secondRow = useRef<HTMLDivElement>(null)
  const thirdRow = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (reduceMotion) {
      return
    }
    const id = setInterval(
      () =>
        setPhase((current) =>
          current === 'prompt' ? 'shortcut' : current === 'shortcut' ? 'wrap' : 'prompt'
        ),
      DWELL_MS
    )
    return () => clearInterval(id)
  }, [reduceMotion])

  useEffect(() => {
    const measure = (): void =>
      setHeights([firstRow.current?.offsetHeight ?? 0, secondRow.current?.offsetHeight ?? 0])
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    for (const row of [firstRow, secondRow, thirdRow]) {
      if (row.current) {
        observer.observe(row.current)
      }
    }
    return () => observer.disconnect()
  }, [prompt, shortcutHint])

  if (reduceMotion) {
    return (
      <div
        aria-hidden
        ref={firstRow}
        className="pointer-events-none absolute top-1 right-2 left-2 text-sm text-chat-foreground-faint"
      >
        {prompt}
      </div>
    )
  }

  // The third row repeats the first, so the wrap scrolls onto it and then snaps back unseen.
  const offset =
    phase === 'prompt' ? 0 : phase === 'shortcut' ? heights[0] : heights[0] + heights[1]
  // The box is the height of the line it shows, never the taller of the two: a shorter line at rest
  // must not leak the top of the next one.
  const viewportHeight = phase === 'shortcut' ? heights[1] : heights[0]

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-1 right-2 left-2 overflow-hidden text-sm text-chat-foreground-faint motion-safe:transition-[height] motion-safe:duration-500 motion-safe:ease-in-out"
      style={viewportHeight > 0 ? { height: `${viewportHeight}px` } : undefined}
      onTransitionEnd={() => {
        if (phase === 'wrap') {
          setPhase('prompt')
        }
      }}
    >
      <div
        className={cn(
          'flex w-full flex-col will-change-transform',
          phase === 'prompt' ? 'transition-none' : 'transition-transform duration-500 ease-in-out'
        )}
        style={{ transform: `translateY(-${offset}px)` }}
      >
        <div ref={firstRow} className="w-full shrink-0 break-words">
          {prompt}
        </div>
        <div ref={secondRow} className="w-full shrink-0 break-words">
          {shortcutHint}
        </div>
        <div ref={thirdRow} className="w-full shrink-0 break-words">
          {prompt}
        </div>
      </div>
    </div>
  )
}
