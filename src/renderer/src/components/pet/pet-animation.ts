import type { PetBobMode, SpriteAnimation } from '#shared/pets/pet-types'
import type { PetAgentBaseAnimation } from '../../../../shared/pets/pet-window-types'

export type PetAnimationName = PetAgentBaseAnimation | 'jumping' | 'running-right' | 'running-left'

export type PetDragAnimation = 'running-right' | 'running-left' | null

// Advance horizontal hysteresis only after accepted travel so slow diagonal drags accumulate.
export function nextPetDragAnimation(
  current: PetDragAnimation,
  deltaX: number
): { animation: PetDragAnimation; accepted: boolean } {
  if (deltaX >= 4) {
    return { animation: 'running-right', accepted: true }
  }
  if (deltaX <= -4) {
    return { animation: 'running-left', accepted: true }
  }
  return { animation: current, accepted: false }
}

export function resolvePetAnimationName(
  base: PetAgentBaseAnimation,
  {
    dragging,
    dragAnimation,
    hovering
  }: {
    dragging: boolean
    dragAnimation: PetDragAnimation
    hovering: boolean
  }
): PetAnimationName {
  // Horizontal drags run toward the pointer; stationary grabs retain live agent state, and plain hover jumps.
  if (dragging) {
    return dragAnimation ?? base
  }
  if (hovering) {
    return 'jumping'
  }
  return base
}

export function resolvePetMotionState({
  bobMode,
  animations,
  documentVisible,
  reducedMotion,
  dragging,
  dragAnimation
}: {
  bobMode: PetBobMode
  animations: Record<string, SpriteAnimation | undefined> | undefined
  documentVisible: boolean
  reducedMotion: boolean
  dragging: boolean
  dragAnimation: PetDragAnimation
}): { spriteAnimate: boolean; shouldBob: boolean; bobAnimate: boolean } {
  const motionAllowed = documentVisible && !reducedMotion
  // Stationary/vertical grabs pause at frame 0; horizontal drags animate running rows, while bob always pauses.
  const spriteAnimate = motionAllowed && (!dragging || dragAnimation !== null)
  // Persisted animations are unvalidated, so tolerate missing entries.
  const hasOwnAnimation = Object.values(animations ?? {}).some((anim) => (anim?.frames ?? 0) > 1)
  const shouldBob = bobMode === 'on' || (bobMode === 'auto' && !hasOwnAnimation)
  const bobAnimate = shouldBob && motionAllowed && !dragging
  return { spriteAnimate, shouldBob, bobAnimate }
}
