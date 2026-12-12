import { useEffect, useRef, useState } from 'react'
import type { PetLookDirection } from './pet-agent-state'
import { petLookDirectionFromPointer } from './pet-look-direction'

type Point = { x: number; y: number }

// Track the pointer on the window (the pet itself only sees hover) and publish direction changes only.
export function usePetLookDirection(
  position: Point,
  size: number,
  enabled: boolean
): PetLookDirection | null {
  const [direction, setDirection] = useState<PetLookDirection | null>(null)
  const centerRef = useRef<Point>({ x: position.x + size / 2, y: position.y + size / 2 })
  useEffect(() => {
    centerRef.current = { x: position.x + size / 2, y: position.y + size / 2 }
  }, [position.x, position.y, size])

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return
    }
    const onPointerMove = (event: PointerEvent): void => {
      const next = petLookDirectionFromPointer(
        { x: event.clientX, y: event.clientY },
        centerRef.current
      )
      // Null only at the exact center; keep the last direction instead of flashing idle.
      if (next !== null) {
        setDirection((current) => (current === next ? current : next))
      }
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    return () => window.removeEventListener('pointermove', onPointerMove)
  }, [enabled])

  return direction
}
