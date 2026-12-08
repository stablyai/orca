import React from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'
import { hasNativeLoaders } from '@/components/ui/native-loaders'

// Offscreen rings drop their animation; the restart on reveal re-anchors phase via animationstart.
function observeSpinner(el: HTMLSpanElement): () => void {
  return observeOffscreenAnimation(el)
}

// Why thinner below 12px: a 2px border on a 6–8px ring leaves almost no hole and reads as a blob.
function spinnerStrokePx(size: number): number {
  return size >= 12 ? 1.75 : 1.5
}

// Fill the whole ring under reduced motion so the frozen mark looks intentional (#9515).
const RING_STYLE_CLASS =
  'block shrink-0 rounded-full border-solid border-agent-working-text/25 border-t-agent-working-text motion-reduce:border-agent-working-text'
const CSS_BASE_CLASS = `agent-working-spinner ${RING_STYLE_CLASS}`
const NATIVE_BASE_CLASS = `native-loader-spin ${RING_STYLE_CLASS}`

function buildPresetClasses(baseClass: string): Record<number, string> {
  return {
    7: `${baseClass} size-[7px] border-[1.5px]`,
    8: `${baseClass} size-2 border-[1.5px]`,
    10: `${baseClass} size-2.5 border-[1.5px]`,
    12: `${baseClass} size-3 border-[1.75px]`
  }
}

// Scale standard diameters with the UI spacing token, including native chat’s size setting.
const CSS_PRESET_CLASS = buildPresetClasses(CSS_BASE_CLASS)
const NATIVE_PRESET_CLASS = buildPresetClasses(NATIVE_BASE_CLASS)

/** The one agent "working" mark: an arc over a faint track, offloaded to the OS compositor on
 *  Stably Electron (CoreAnimation / DirectComposition / Linux Viz) with CSS compositor fallback.
 *  Callers pick only the diameter; stroke and color follow from it. */
export const AgentWorkingSpinner = React.memo(function AgentWorkingSpinner({
  size,
  className
}: {
  /** Outer diameter in px at the default UI size. */
  size: number
  className?: string
}): React.JSX.Element {
  const native = hasNativeLoaders()
  const baseClass = native ? NATIVE_BASE_CLASS : CSS_BASE_CLASS
  const preset = (native ? NATIVE_PRESET_CLASS : CSS_PRESET_CLASS)[size]
  return (
    <span
      ref={observeSpinner}
      onAnimationStart={native ? undefined : handleSpinnerAnimationStart}
      data-agent-spinner=""
      data-native-loader={native ? 'arc' : undefined}
      style={
        preset === undefined
          ? { width: size, height: size, borderWidth: spinnerStrokePx(size) }
          : undefined
      }
      className={
        className === undefined ? (preset ?? baseClass) : cn(preset ?? baseClass, className)
      }
    />
  )
})
