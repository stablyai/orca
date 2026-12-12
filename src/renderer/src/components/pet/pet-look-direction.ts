import {
  CODEX_PET_LOOK_ANIMATIONS,
  CODEX_PET_LOOK_DIRECTION_COUNT,
  codexPetLookAnimationName
} from '../../../../shared/pets/codex-pet-sprite-defaults'
import type { SpriteAnimation } from '../../../../shared/pets/pet-types'
import type { PetLookDirection } from './pet-agent-state'

type Point = { x: number; y: number }

const PET_LOOK_DIRECTIONS: PetLookDirection[] = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15
]

/** Angle clockwise from up in degrees, normalized to [0, 360); screen y points down. */
export function petLookAngleDegrees(deltaX: number, deltaY: number): number | null {
  if (deltaX === 0 && deltaY === 0) {
    return null
  }
  const degrees = (Math.atan2(deltaX, -deltaY) * 180) / Math.PI
  return ((degrees % 360) + 360) % 360
}

/** Quantize to the nearest of 16 directions; exact half-steps round clockwise. */
export function petLookDirectionFromDelta(deltaX: number, deltaY: number): PetLookDirection | null {
  const angle = petLookAngleDegrees(deltaX, deltaY)
  if (angle === null) {
    return null
  }
  const step = 360 / CODEX_PET_LOOK_DIRECTION_COUNT
  // Epsilon keeps exact half-steps clockwise despite trig rounding (e.g. 348.75 degrees).
  const index = Math.floor((angle + step / 2 + 1e-9) / step) % CODEX_PET_LOOK_DIRECTION_COUNT
  return PET_LOOK_DIRECTIONS[index] ?? null
}

export function petLookDirectionFromPointer(
  pointer: Point,
  center: Point
): PetLookDirection | null {
  return petLookDirectionFromDelta(pointer.x - center.x, pointer.y - center.y)
}

export function petLookAnimationName(direction: PetLookDirection): string {
  return codexPetLookAnimationName(direction)
}

/** True when the sprite defines any look still, so pointer tracking is worth starting. */
export function hasPetLookAnimations(
  animations: Record<string, SpriteAnimation> | undefined
): boolean {
  return (
    !!animations &&
    Object.keys(CODEX_PET_LOOK_ANIMATIONS).some((name) => animations[name] !== undefined)
  )
}
