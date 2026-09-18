import { createContext, useCallback, useContext, useEffect, useState } from 'react'

// Why: keep-mounted surfaces portal overlays to document.body; a subtree sets false to force-close them without unmounting draft state.
export const OverlayAllowedContext = createContext(true)

export function useGatedOverlayState(
  open: boolean | undefined,
  defaultOpen: boolean | undefined,
  onOpenChange: ((open: boolean) => void) | undefined
): [boolean, (open: boolean) => void] {
  const allowed = useContext(OverlayAllowedContext)
  const controlled = open !== undefined
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false)
  const currentOpen = controlled ? open : uncontrolledOpen

  useEffect(() => {
    if (allowed || controlled || !currentOpen) {
      return
    }
    setUncontrolledOpen(false)
  }, [allowed, controlled, currentOpen])

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!allowed) {
        if (!controlled) {
          setUncontrolledOpen(false)
        }
        return
      }
      if (!controlled) {
        setUncontrolledOpen(nextOpen)
      }
      onOpenChange?.(nextOpen)
    },
    [allowed, controlled, onOpenChange]
  )

  return [allowed ? currentOpen : false, setOpen]
}

export function useGatedOverlayOpen(
  open: boolean | undefined,
  onOpenChange?: (open: boolean) => void,
  defaultOpen?: boolean
): { open: boolean; onOpenChange: (open: boolean) => void } {
  const [gatedOpen, setOpen] = useGatedOverlayState(open, defaultOpen, onOpenChange)
  return { open: gatedOpen, onOpenChange: setOpen }
}
