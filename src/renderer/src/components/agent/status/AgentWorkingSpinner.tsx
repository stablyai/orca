import React from 'react'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'
import { hasNativeLoaders } from '@/components/ui/native-loaders'

// Offscreen rings drop their animation; the restart on reveal re-anchors phase via animationstart.
function observeSpinner(el: HTMLSpanElement): () => void {
  return observeOffscreenAnimation(el)
}

// On Stably Electron, offloads rotation to the OS compositor (CoreAnimation / DirectComposition / Linux Viz).
// Falls back to CSS compositor rotation on stock Electron / web; callers provide size.
export function AgentWorkingSpinner({ className }: { className?: string }): React.JSX.Element {
  const native = hasNativeLoaders()
  return (
    <span
      ref={observeSpinner}
      onAnimationStart={native ? undefined : handleSpinnerAnimationStart}
      data-agent-spinner=""
      data-native-loader={native ? 'arc' : undefined}
      className={cn(
        // Fill the top under reduced motion so the frozen ring looks intentional (#9515).
        native ? 'native-loader-spin' : 'agent-working-spinner',
        'block rounded-full border-2 border-agent-working border-t-transparent motion-reduce:border-t-agent-working',
        className
      )}
    />
  )
}
