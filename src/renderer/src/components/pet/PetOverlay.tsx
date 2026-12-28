import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { PetCharacter } from './PetCharacter'
import { usePetAgentBaseAnimation } from './use-pet-agent-base-animation'
import { saveStoredPosition, usePetOverlayPosition } from './usePetOverlayPosition'
import { usePetPointerInteraction } from './usePetPointerInteraction'
import { usePetUrl } from './usePetUrl'

export function PetOverlay(): React.JSX.Element {
  const pet = usePetUrl()
  const size = useAppStoreKey('petSize')
  const bobMode = useAppStoreKey('petBobMode')
  const baseAnimation = usePetAgentBaseAnimation()
  // Why: `orca plugin shot` keeps Orca's floating overlays out of the picture.
  const capturing = usePluginViewCaptureStore((s) => s.capturing)

  const { preferredPosition, position, moveTo } = usePetOverlayPosition(size)
  const interaction = usePetPointerInteraction(position, moveTo)
  const { dragging } = interaction

  useEffect(() => {
    if (dragging) {
      return
    }
    saveStoredPosition(preferredPosition)
  }, [dragging, preferredPosition])

  return (
    // Only the content-fit wrapper takes pointer events so empty overlay space cannot block app chrome.
    <div
      aria-hidden
      className="pointer-events-none fixed z-40"
      style={{
        left: position.x,
        top: position.y,
        width: size,
        height: size,
        visibility: capturing ? 'hidden' : undefined
      }}
    >
      <div className="pointer-events-none flex size-full items-center justify-end">
        <PetCharacter
          pet={pet}
          size={size}
          baseAnimation={baseAnimation}
          interaction={interaction}
          bobMode={bobMode}
        />
      </div>
    </div>
  )
}
