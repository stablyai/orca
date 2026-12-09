import { useEffect, useRef, useState } from 'react'
import type { HostProfile } from '../../host-catalog/host-profile'

/**
 * The desktop a per-desktop tab shows; it stays put until the user picks another or it is unpaired.
 * Without a pick that is the desktop the tab first showed, kept while it is offline, so the tab
 * never moves to whichever desktop happens to be connected.
 */
export function useHomeTabHost(hosts: readonly HostProfile[], preferred: readonly HostProfile[]) {
  const [picked, setPicked] = useState<string | null>(null)
  const shownRef = useRef<string | null>(null)
  const paired = (hostId: string | null): HostProfile | undefined =>
    hostId === null ? undefined : hosts.find((candidate) => candidate.id === hostId)
  const host = paired(picked) ?? paired(shownRef.current) ?? preferred[0] ?? hosts[0] ?? null
  const hostId = host?.id ?? null
  useEffect(() => {
    shownRef.current = hostId
  }, [hostId])
  return { host, pick: setPicked }
}
