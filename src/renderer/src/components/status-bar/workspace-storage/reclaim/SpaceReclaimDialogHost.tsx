import React from 'react'
import { SpaceReclaimDialog } from './SpaceReclaimDialog'
import { useSpaceReclaimOpen } from '@/lib/workspace-disk-space/space-reclaim-open-store'

/** Mounts the "Free up space" dialog once something opens it, then keeps it for its close animation. */
export function SpaceReclaimDialogHost(): React.JSX.Element | null {
  const wanted = useSpaceReclaimOpen((s) => s.hostId !== null)
  const [mounted, setMounted] = React.useState(false)
  if (wanted && !mounted) {
    setMounted(true)
  }
  return mounted ? <SpaceReclaimDialog /> : null
}
