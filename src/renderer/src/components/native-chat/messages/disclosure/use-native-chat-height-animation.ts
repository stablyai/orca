import { useState } from 'react'

/** A panel that mounts open stands at full height at once: its opening animation would be measured at
 *  zero height before Radix cancels it, which pulls the page down. */
export function useNativeChatHeightAnimation(open: boolean): 'none' | 'height' {
  const [mountedOpen, setMountedOpen] = useState(open)
  if (mountedOpen && !open) {
    setMountedOpen(false)
  }
  return mountedOpen && open ? 'none' : 'height'
}
