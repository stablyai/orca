import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_DIRECTION_PAD_PLACEMENT,
  loadTerminalDirectionPadPlacement,
  readCachedTerminalDirectionPadPlacement,
  saveTerminalDirectionPadPlacement,
  type TerminalDirectionPadPlacement
} from '../../key-input/terminal-direction-pad-placement'

export function useTerminalDirectionPadPlacement() {
  const [placement, setPlacement] = useState<TerminalDirectionPadPlacement>(
    () => readCachedTerminalDirectionPadPlacement() ?? DEFAULT_DIRECTION_PAD_PLACEMENT
  )
  // Keep ref reads/writes inside effects and handlers to satisfy React Compiler rules.
  const loadedRef = useRef(false)
  const placementEditedRef = useRef(false)
  const pendingOpenRef = useRef<boolean | null>(null)

  useEffect(() => {
    let stale = false
    void loadTerminalDirectionPadPlacement().then((loaded) => {
      if (stale) {
        return
      }
      loadedRef.current = true
      const pendingOpen = pendingOpenRef.current
      if (pendingOpen !== null) {
        pendingOpenRef.current = null
        if (placementEditedRef.current) {
          setPlacement((current) => ({ ...current, open: pendingOpen }))
        } else {
          const next = { ...loaded, open: pendingOpen }
          setPlacement(next)
          void saveTerminalDirectionPadPlacement(next).catch(() => {})
        }
      } else if (!placementEditedRef.current) {
        setPlacement(loaded)
      }
    })
    return () => {
      stale = true
    }
  }, [])

  const togglePadOpen = () => {
    const next = { ...placement, open: !placement.open }
    pendingOpenRef.current = next.open
    setPlacement(next)
    if (loadedRef.current) {
      pendingOpenRef.current = null
      void saveTerminalDirectionPadPlacement(next).catch(() => {})
    }
  }

  const persistPlacement = (next: TerminalDirectionPadPlacement, settled: boolean) => {
    placementEditedRef.current = true
    setPlacement(next)
    if (settled) {
      void saveTerminalDirectionPadPlacement(next).catch(() => {})
    }
  }

  return { placement, togglePadOpen, persistPlacement }
}
