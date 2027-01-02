import { useEffect, useState } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { PET_BOB_MODE_DEFAULT, type PetBobMode } from '#shared/pets/pet-types'
import type { PetAgentBaseAnimation } from '../../../../shared/pets/pet-window-types'
import { resolvePetAnimationName } from './pet-animation'
import { DetectedSpriteFrame, SpriteFrame } from './pet-sprite-frames'
import { OFFLOADABLE_IMAGE_BACKGROUND } from './sprite-animation-css'
import type { PetPointerInteraction } from './usePetPointerInteraction'
import type { ResolvedPet } from './use-resolved-pet'

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  )
  useEffect(() => {
    const onChange = (): void => {
      setVisible(document.visibilityState === 'visible')
    }
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])
  return visible
}

// Keep runtime CSS keywords outside translation so locales cannot invalidate animation.
const PET_BOB_KEYFRAMES_CSS =
  '@keyframes pet-bob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-4px); } }'

/** The bobbing, grabbable sprite, shared by the in-window overlay and the pet's own window. */
export function PetCharacter({
  pet,
  size,
  baseAnimation,
  interaction,
  bobMode = PET_BOB_MODE_DEFAULT,
  steppedBob = false
}: {
  pet: ResolvedPet
  size: number
  baseAnimation: PetAgentBaseAnimation
  interaction: PetPointerInteraction
  bobMode?: PetBobMode
  // One whole-pixel step at a time: a smooth bob redraws an always-on-top window at the display's full rate.
  steppedBob?: boolean
}): React.JSX.Element {
  const documentVisible = useDocumentVisible()
  const reducedMotion = usePrefersReducedMotion()
  const { url, sprite, detected } = pet
  const { dragging, dragAnimation, hovering, dragGeneration, handlers } = interaction
  const motionAllowed = documentVisible && !reducedMotion
  // Stationary/vertical grabs pause at frame 0; horizontal drags animate running rows, while bob always pauses.
  const spriteAnimate = motionAllowed && (!dragging || dragAnimation !== null)
  const bobAnimate = motionAllowed && !dragging
  // Persisted animations are unvalidated, so tolerate missing entries.
  const hasOwnAnimation = Object.values(sprite?.animations ?? {}).some((anim) => anim?.frames > 1)
  const shouldBob = bobMode === 'on' || (bobMode === 'auto' && !hasOwnAnimation)
  const animationName = resolvePetAnimationName(baseAnimation, {
    dragging,
    dragAnimation,
    hovering
  })
  return (
    <div
      {...handlers}
      className="pointer-events-auto flex h-fit w-fit select-none"
      style={{
        cursor: dragging ? 'grabbing' : 'grab',
        // Keep play state in the shorthand: changing `animation` alone would reset it to running.
        animation: shouldBob
          ? `pet-bob 1.2s ${steppedBob ? 'steps(4)' : 'ease-in-out'} infinite ${bobAnimate ? 'running' : 'paused'}`
          : 'none',
        touchAction: 'none',
        // Keep a minimum grab area while loading would otherwise collapse fit-content dimensions.
        minWidth: 24,
        minHeight: 24
      }}
    >
      <style>{PET_BOB_KEYFRAMES_CSS}</style>
      {sprite ? (
        // Remount per URL so pet changes cannot inherit the prior animation’s currentTime.
        <SpriteFrame
          key={url}
          url={url}
          sprite={sprite}
          animate={spriteAnimate}
          maxSize={size}
          animationName={animationName}
          restartKey={dragGeneration}
        />
      ) : detected ? (
        <DetectedSpriteFrame detected={detected} animate={spriteAnimate} maxSize={size} />
      ) : (
        // Fit-content parents give max-full no fixed size; cap the image explicitly to preserve clamping bounds.
        <img
          src={url}
          alt=""
          className="max-h-full max-w-full object-contain"
          style={{ maxWidth: size, maxHeight: size, backgroundImage: OFFLOADABLE_IMAGE_BACKGROUND }}
          draggable={false}
        />
      )}
    </div>
  )
}
