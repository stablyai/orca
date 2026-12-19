import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import type { PetAgentBaseAnimation, PetDragAnimation } from './pet-agent-state'
import type { PetOverlayPosition } from './usePetOverlayPosition'
import { usePetPointerInteraction, type PetPointerInteraction } from './usePetPointerInteraction'
import {
  PET_PERCH_INITIAL_WALK,
  advancePetPerchWalk,
  petPerchPosition,
  petPerchTrackWidth,
  petPerchWalkAnimation,
  shouldPetPerchWalk,
  type PetPerchRect,
  type PetPerchWalk,
  type PetSpriteBox
} from './pet-composer-perch'

// A frame after a stall must not teleport the pet across the composer.
const MAX_FRAME_DT_MS = 100

// Layout size, not the bob transform, so the box stays still while the sprite bobs.
function usePetSpriteBox(): [PetSpriteBox | null, (element: HTMLElement | null) => void] {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [box, setBox] = useState<PetSpriteBox | null>(null)
  useEffect(() => {
    if (!element) {
      return
    }
    const observer = new ResizeObserver(() => {
      setBox((prev) =>
        prev?.width === element.offsetWidth && prev.height === element.offsetHeight
          ? prev
          : { width: element.offsetWidth, height: element.offsetHeight }
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [box, setElement]
}

function newestPerchRect(rects: Readonly<Record<string, PetPerchRect>>): PetPerchRect | null {
  return Object.values(rects).at(-1) ?? null
}

// One rAF loop runs only while `walking`; it is the walk's only writer and commits per whole pixel or phase change.
function usePetPerchWalkLoop(
  walking: boolean,
  trackPx: number,
  setWalk: Dispatch<SetStateAction<PetPerchWalk>>
): void {
  const walkRef = useRef(PET_PERCH_INITIAL_WALK)
  useEffect(() => {
    if (!walking) {
      return
    }
    let raf = 0
    let last: number | null = null
    let committed = walkRef.current
    const tick = (now: number): void => {
      const dt = last === null ? 0 : Math.min(now - last, MAX_FRAME_DT_MS)
      last = now
      const next = advancePetPerchWalk(walkRef.current, dt, trackPx)
      walkRef.current = next
      if (next.target !== committed.target || Math.abs(next.t - committed.t) * trackPx >= 1) {
        committed = next
        setWalk(next)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      setWalk(walkRef.current)
    }
  }, [walking, trackPx, setWalk])
}

export type PetPerchedPointer = {
  // The composer edge the pet stands on; null when perching is off or no focused composer is shown.
  perchRect: PetPerchRect | null
  // The running row while walking the edge; null otherwise.
  walkAnimation: PetDragAnimation
  pointer: PetPointerInteraction & { position: { x: number; y: number } }
  // Attach to the drawn sprite box so the perch stands the sprite, not its overlay square, on the edge.
  spriteRef: (element: HTMLElement | null) => void
}

/** Places the pet on the focused composer's top edge while perching is on, else at its dropped position; walks it
 *  only while `shouldPetPerchWalk` holds; dragging a perched pet turns perching off and moves the dropped position. */
export function usePetPerchedPointer({
  size,
  baseAnimation,
  dropped,
  documentVisible,
  reducedMotion
}: {
  size: number
  baseAnimation: PetAgentBaseAnimation
  dropped: PetOverlayPosition
  documentVisible: boolean
  reducedMotion: boolean
}): PetPerchedPointer {
  const perchOn = useAppStoreKey('petPerchOnComposer')
  const newestRect = useAppStoreKey('petPerchComposerRects', newestPerchRect)
  const perchRect = perchOn ? newestRect : null
  const [measuredSprite, spriteRef] = usePetSpriteBox()
  const sprite = measuredSprite ?? { width: size, height: size }
  const trackPx = perchRect ? petPerchTrackWidth(perchRect, sprite) : 0
  const [walk, setWalk] = useState(PET_PERCH_INITIAL_WALK)
  const position = perchRect ? petPerchPosition(perchRect, size, sprite, walk.t) : dropped.position
  const pointer = usePetPointerInteraction(position, (next) => {
    if (perchRect) {
      appStoreActions.setPetPerchOnComposer(false)
    }
    dropped.moveTo(next)
  })
  const windowActive = useWindowActive(perchRect !== null)
  const walking =
    perchRect !== null &&
    shouldPetPerchWalk({
      baseAnimation,
      dragging: pointer.dragging,
      hovering: pointer.hovering,
      documentVisible,
      windowActive,
      reducedMotion,
      trackPx
    })
  usePetPerchWalkLoop(walking, trackPx, setWalk)
  return {
    perchRect,
    walkAnimation: walking ? petPerchWalkAnimation(walk) : null,
    pointer: { ...pointer, position },
    spriteRef
  }
}
