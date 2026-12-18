import React from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'

// Offscreen rings drop their animation; the restart on reveal re-anchors phase via animationstart.
function observeSpinner(el: HTMLSpanElement): () => void {
  return observeOffscreenAnimation(el)
}

// Why thinner below 12px: a 2px border on a 6–8px ring leaves almost no hole and reads as a blob.
function spinnerStrokePx(size: number): number {
  return size >= 12 ? 1.75 : 1.5
}

// Fill the whole ring under reduced motion so the frozen mark looks intentional (#9515).
const BASE_CLASS =
  'agent-working-spinner block shrink-0 rounded-full border-solid border-agent-working-text/25 border-t-agent-working-text motion-reduce:border-agent-working-text'

// Scale standard diameters with the UI spacing token, including native chat’s size setting.
const PRESET_CLASS: Record<number, string> = {
  7: `${BASE_CLASS} size-[7px] border-[1.5px]`,
  8: `${BASE_CLASS} size-2 border-[1.5px]`,
  10: `${BASE_CLASS} size-2.5 border-[1.5px]`,
  12: `${BASE_CLASS} size-3 border-[1.75px]`
}

/** The one agent "working" mark: an arc over a faint track, rotated on the compositor (CSS) so it
 *  costs no JS input-thread work. Callers pick the diameter (or omit it to size via className). */
export const AgentWorkingSpinner = React.memo(function AgentWorkingSpinner({
  size,
  className
}: {
  /** Outer diameter in px at the default UI size. Omit to size via className (e.g. inset ring). */
  size?: number
  className?: string
}): React.JSX.Element {
  const preset = size === undefined ? undefined : PRESET_CLASS[size]
  return (
    <span
      ref={observeSpinner}
      aria-hidden="true"
      onAnimationStart={handleSpinnerAnimationStart}
      data-agent-spinner=""
      style={
        size !== undefined && preset === undefined
          ? { width: size, height: size, borderWidth: spinnerStrokePx(size) }
          : undefined
      }
      className={
        className === undefined ? (preset ?? BASE_CLASS) : cn(preset ?? BASE_CLASS, className)
      }
    />
  )
})
