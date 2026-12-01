import React from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'

function observeBraille(el: HTMLSpanElement): () => void {
  return observeOffscreenAnimation(el)
}

const BRAILLE_DOTS: readonly { x: number; y: number; idx: number }[] = [
  { x: 0.7, y: 1, idx: 0 },
  { x: 4.9, y: 1, idx: 1 },
  { x: 4.9, y: 4.2, idx: 2 },
  { x: 4.9, y: 7.4, idx: 3 },
  { x: 4.9, y: 10.6, idx: 4 },
  { x: 0.7, y: 10.6, idx: 5 },
  { x: 0.7, y: 7.4, idx: 6 },
  { x: 0.7, y: 4.2, idx: 7 }
]

/** 2x4 Braille dot-matrix orbit spinner; pauses offscreen and under prefers-reduced-motion. */
export function WorkspaceBrailleSpinner({
  size = 'md',
  className,
  title
}: {
  size?: 'xs' | 'sm' | 'md'
  className?: string
  title?: string
}): React.JSX.Element {
  const dims =
    size === 'xs'
      ? { box: 'h-3 w-2', w: 6, h: 10 }
      : size === 'sm'
        ? { box: 'h-3.5 w-2.5', w: 7, h: 11 }
        : { box: 'h-4 w-3', w: 8, h: 13 }

  return (
    <span
      ref={observeBraille}
      data-workspace-braille-spinner=""
      title={title}
      aria-hidden="true"
      className={cn(
        'workspace-braille-spinner inline-flex shrink-0 items-center justify-center text-muted-foreground',
        dims.box,
        className
      )}
    >
      <svg viewBox="0 0 8 14" width={dims.w} height={dims.h} fill="currentColor" className="block">
        {BRAILLE_DOTS.map((dot) => (
          <rect
            key={dot.idx}
            x={dot.x}
            y={dot.y}
            width={2.2}
            height={2.2}
            rx={0.45}
            className={`workspace-braille-dot workspace-braille-dot-${dot.idx}`}
          />
        ))}
      </svg>
    </span>
  )
}
