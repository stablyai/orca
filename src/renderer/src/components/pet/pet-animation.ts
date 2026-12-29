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
