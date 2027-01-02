import React from 'react'
import { agentLoaderStyle } from '#shared/settings/new-agent-loader'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import {
  handlePulseAnimationStart,
  handleSpinnerAnimationStart
} from '@/components/ui/shared-animation-clock'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AgentWorkingBraille } from './AgentWorkingBraille'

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
  12: 'size-3',
  14: 'size-3.5',
  16: 'size-4'
}

// Below this the braille dots are about a pixel each and blur into specks on a 1x screen.
const MIN_BRAILLE_SIZE = 8

function AgentWorkingPulseDot({
  className,
  style
}: {
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      style={style}
      className={cn('flex shrink-0 items-center justify-center', className)}
    >
      <span
        ref={observeOffscreenAnimation}
        onAnimationStart={handlePulseAnimationStart}
        data-agent-spinner=""
        className="agent-working-pulse block size-[5px] shrink-0 rounded-full bg-agent-working forced-colors:bg-[CanvasText]"
      />
    </span>
  )
}

/** The one agent "working" mark: braille dots (a pulsing dot when too small for them), or with "New
 *  agent loader" off an arc over a faint track. Both animate on the compositor (CSS), so they cost no
 *  JS input-thread work. Callers pick the diameter (or omit it to size via className). */
export const AgentWorkingSpinner = React.memo(function AgentWorkingSpinner({
  size,
  className,
  ringClassName,
  classic
}: {
  /** Outer diameter in px at the default UI size. Omit to size via className (e.g. inset ring). */
  size?: number
  /** Positions the ring's box. */
  className?: string
  /** Styles the ring itself. */
  ringClassName?: string
  /** Drawn instead of the ring, for places whose spinner was never the ring. */
  classic?: React.JSX.Element
}): React.JSX.Element {
  const loader = useAppStoreKey('settings', agentLoaderStyle)
  const presetSize = size === undefined ? undefined : PRESET_SIZE_CLASS[size]
  const style =
    size !== undefined && presetSize === undefined ? { width: size, height: size } : undefined
  // A ring without a size outlines a face, which the dots would cover.
  if (loader !== 'ring' && size !== undefined) {
    const markClass = cn(presetSize, className)
    return size < MIN_BRAILLE_SIZE ? (
      <AgentWorkingPulseDot style={style} className={markClass} />
    ) : (
      <AgentWorkingBraille style={style} className={markClass} smooth={loader === 'smooth'} />
    )
  }
  if (classic) {
    return classic
  }
  return (
    <span
      aria-hidden="true"
      style={style}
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
