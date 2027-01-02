import { useEffect, useState } from 'react'
import { sideWithRoom, type PeekSide } from './link-peek-side'
import type { PreviewAnchor } from './PreviewLink'

/** Where the card opens: `side`, or for 'left' whichever side `place` last found room on. */
export function useLinkPeekSide(
  side: PeekSide,
  open: boolean,
  trigger: React.RefObject<PreviewAnchor | null>
): { placed: PeekSide; place: () => void } {
  const [placed, setPlaced] = useState<PeekSide>(side)
  // A window resized under an open card can leave the side it opened on without room.
  useEffect(() => {
    if (!open || side !== 'left') {
      return
    }
    let frame = 0
    const placeAgain = (): void => {
      cancelAnimationFrame(frame)
      // After the popover holding the link has moved with the window.
      frame = requestAnimationFrame(() =>
        setPlaced(sideWithRoom(side, trigger.current?.node ?? null))
      )
    }
    window.addEventListener('resize', placeAgain)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', placeAgain)
    }
  }, [open, side, trigger])
  return { placed, place: () => setPlaced(sideWithRoom(side, trigger.current?.node ?? null)) }
}
