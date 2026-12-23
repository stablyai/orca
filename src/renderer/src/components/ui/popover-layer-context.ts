import { createContext, useContext } from 'react'

/** True inside popover content: overlays opened from there must stack over the popover (z-[60]). */
export const PopoverLayerContext = createContext(false)

export function useInsidePopover(): boolean {
  return useContext(PopoverLayerContext)
}

/** True inside a dialog or sheet elevated over a popover (z-[65]): nested popovers must stack above it (z-[70]). */
export const ElevatedDialogLayerContext = createContext(false)

export function useInsideElevatedDialog(): boolean {
  return useContext(ElevatedDialogLayerContext)
}
