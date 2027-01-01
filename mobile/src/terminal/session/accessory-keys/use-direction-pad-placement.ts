import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_DIRECTION_PAD_PLACEMENT,
  loadTerminalDirectionPadPlacement,
  saveTerminalDirectionPadPlacement,
  type TerminalDirectionPadPlacement
} from '../../key-input/terminal-direction-pad-placement'

/** Where the user left the floating pad, saved once a drag settles. */
export function useDirectionPadPlacement() {
  const [placement, setPlacement] = useState<TerminalDirectionPadPlacement>(
    DEFAULT_DIRECTION_PAD_PLACEMENT
  )
  // A drag or lock that lands before the saved placement is read is newer than it.
  const placementEditedRef = useRef(false)
  useEffect(() => {
    let stale = false
    void loadTerminalDirectionPadPlacement().then((loaded) => {
      if (!stale && !placementEditedRef.current) {
        setPlacement(loaded)
      }
    })
    return () => {
      stale = true
    }
  }, [])
  const persistPlacement = (next: TerminalDirectionPadPlacement, settled: boolean) => {
    placementEditedRef.current = true
    setPlacement(next)
    if (settled) {
      void saveTerminalDirectionPadPlacement(next).catch(() => {})
    }
  }
  return [placement, persistPlacement] as const
}
