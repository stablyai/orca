import React from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'

// Offscreen rings drop their animation; the restart on reveal re-anchors phase via animationstart.
function observeSpinner(el: HTMLSpanElement): () => void {
  return observeOffscreenAnimation(el)
}

// Why thinner below 12px: a 2px border on a 6–8px ring leaves almost no hole and reads as a blob.
function spinnerStrokeClass(size: number): string {
  return size >= 12 ? 'border-[1.75px]' : 'border-[1.5px]'
}

// Fill the whole ring under reduced motion so the frozen mark looks intentional (#9515).
const BASE_CLASS =
  'agent-working-spinner block size-full rounded-full border-solid border-agent-working-text/25 border-t-agent-working-text motion-reduce:border-agent-working-text'

// Scale standard diameters with the UI spacing token, including native chat’s size setting.
const PRESET_SIZE_CLASS: Record<number, string> = {
  7: 'size-[7px]',
  8: 'size-2',
  10: 'size-2.5',
  12: 'size-3'
}

/** The one agent "working" mark: an arc over a faint track, rotated on the compositor (CSS) so it
 *  costs no JS input-thread work. Callers pick the diameter (or omit it to size via className). */
export const AgentWorkingSpinner = React.memo(function AgentWorkingSpinner({
  size,
  className,
  ringClassName
}: {
  /** Outer diameter in px at the default UI size. Omit to size via className (e.g. inset ring). */
  size?: number
  /** Positions the ring's box. */
  className?: string
  /** Styles the ring itself. */
  ringClassName?: string
}): React.JSX.Element {
  const presetSize = size === undefined ? undefined : PRESET_SIZE_CLASS[size]
  return (
    <span
      aria-hidden="true"
      style={
        size !== undefined && presetSize === undefined ? { width: size, height: size } : undefined
      }
      className={cn('spinner-layer-bounds block shrink-0', presetSize, className)}
    >
      <span
        ref={observeSpinner}
        onAnimationStart={handleSpinnerAnimationStart}
        data-agent-spinner=""
        className={cn(
          BASE_CLASS,
          size === undefined ? undefined : spinnerStrokeClass(size),
          ringClassName
        )}
      />
    </span>
  )
})
