import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  PET_WINDOW_BOB_PX,
  type PetWindowHost,
  type PetWindowPresentation
} from '../../../../../shared/pets/pet-window-types'
import { PetCharacter } from '../PetCharacter'
import { screenPoint, usePetPointerInteraction } from '../usePetPointerInteraction'
import { useResolvedPet } from '../use-resolved-pet'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window merging needs an interface.
  interface Window {
    petWindowHost: PetWindowHost
  }
}

const ORIGIN = { x: 0, y: 0 }

function PetInWindow({ petId, customPet, size, baseAnimation }: PetWindowPresentation) {
  const pet = useResolvedPet(petId, customPet)
  const frameRef = useRef<HTMLDivElement>(null)
  const grabbedRef = useRef(ORIGIN)
  const interaction = usePetPointerInteraction(
    ORIGIN,
    () => void window.petWindowHost.drag(grabbedRef.current),
    screenPoint,
    () => void window.petWindowHost.openOrca()
  )

  useLayoutEffect(() => {
    const frame = frameRef.current
    if (!frame) {
      return
    }
    const fit = (): void => {
      // An image that has not loaded yet has no size of its own; wait for the real one.
      if (frame.querySelector('img')?.complete === false) {
        return
      }
      // offsetWidth rounds, which would clip a sliver of a fractionally scaled sprite.
      const { width, height } = frame.getBoundingClientRect()
      void window.petWindowHost.fit({
        width: Math.min(size, Math.ceil(width)),
        height: Math.min(size, Math.ceil(height))
      })
    }
    const observer = new ResizeObserver(fit)
    observer.observe(frame)
    // An image can finish loading at the size it already had, which resizes nothing.
    frame.addEventListener('load', fit, true)
    return () => {
      observer.disconnect()
      frame.removeEventListener('load', fit, true)
    }
  }, [size])

  const { dragging } = interaction
  useEffect(() => {
    if (!dragging) {
      return
    }
    return () => void window.petWindowHost.endDrag()
  }, [dragging])

  return (
    <div
      ref={frameRef}
      style={{ width: 'fit-content', marginTop: PET_WINDOW_BOB_PX }}
      onPointerDownCapture={(event) => {
        // A second finger must not move the grab point of the drag already under way.
        if (event.button === 0 && !dragging) {
          grabbedRef.current = { x: Math.round(event.clientX), y: Math.round(event.clientY) }
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        void window.petWindowHost.openMenu()
      }}
    >
      <PetCharacter
        pet={pet}
        size={size}
        baseAnimation={baseAnimation}
        interaction={interaction}
        steppedBob
      />
    </div>
  )
}

export function PetWindowRoot(): React.JSX.Element | null {
  const [presentation, setPresentation] = useState<PetWindowPresentation | null>(null)
  useEffect(() => {
    let superseded = false
    const stop = window.petWindowHost.onPresentation((next) => {
      superseded = true
      setPresentation(next)
    })
    void window.petWindowHost.getPresentation().then((initial) => {
      if (!superseded) {
        setPresentation(initial)
      }
    })
    return () => {
      superseded = true
      stop()
    }
  }, [])
  return presentation ? <PetInWindow {...presentation} /> : null
}
