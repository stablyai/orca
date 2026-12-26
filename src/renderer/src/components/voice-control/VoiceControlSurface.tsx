import { memo, Suspense } from 'react'
import { useAppStore } from '@/store/index'
import { VoiceControlController } from '@/app-shell/root-surfaces/app-root-lazy-surfaces'
import { OverlayBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { selectAppRootSurfaceVoiceControlEnabled } from '@/app-shell/root-surfaces/app-root-surface-settings'

/**
 * Mounts the voice-control controller as an overlay and gates it on the feature setting.
 * Extracted from AppRootSurfaces: the lazy controller import plus its overlay boundary
 * would push that file past its line cap.
 */
export const VoiceControlSurface = memo(function VoiceControlSurface({
  activeView
}: {
  activeView: string
}) {
  const enabled = useAppStore(selectAppRootSurfaceVoiceControlEnabled)
  if (!enabled) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <OverlayBoundary boundaryId="overlay.voice-control" resetKey={activeView}>
        <VoiceControlController />
      </OverlayBoundary>
    </Suspense>
  )
})
