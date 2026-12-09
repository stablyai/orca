import { useCallback, useEffect, useState } from 'react'
import type { HostProfile } from '../../host-catalog/host-profile'
import { loadHomeTabHostId, saveHomeTabHostId, type HomeHostTab } from '../../storage/preferences'

export type HomeTabHostChoice = {
  /** Null while `loading` or with no desktop ready to show. */
  host: HostProfile | null
  /** The saved pick has not loaded, so showing a desktop now could flip to another once it does. */
  loading: boolean
  /** The desktop to keep showing this session: the held one while still paired, else one shown connected. */
  shownHostId: string | null
}

/**
 * The desktop a per-desktop Home tab shows: `picked` this session, else the `saved` pick (undefined
 * until storage answers), else the one `shown` earlier this session, else the first connected.
 * `paired` is every paired desktop; `hosts` only those whose credentials are ready to show.
 */
export function resolveHomeTabHost(input: {
  picked: string | null
  saved: string | null | undefined
  shown: string | null
  paired: readonly { id: string }[]
  hosts: readonly HostProfile[]
  preferred: readonly HostProfile[]
}): HomeTabHostChoice {
  const ready = (id: string | null | undefined): HostProfile | undefined =>
    id ? input.hosts.find((candidate) => candidate.id === id) : undefined
  const shownStillPaired =
    input.shown !== null && input.paired.some((entry) => entry.id === input.shown)
  if (!input.picked && input.saved === undefined && input.hosts.length > 0) {
    return { host: null, loading: true, shownHostId: input.shown }
  }
  const host =
    ready(input.picked) ??
    ready(input.saved) ??
    ready(input.shown) ??
    input.preferred[0] ??
    input.hosts[0] ??
    null
  if (shownStillPaired) {
    return { host, loading: false, shownHostId: input.shown }
  }
  const connected = host !== null && input.preferred.some((candidate) => candidate.id === host.id)
  return { host, loading: false, shownHostId: connected ? host.id : null }
}

/** The desktop a per-desktop tab shows; it stays put until the user picks another or it is unpaired. */
export function useHomeTabHost(
  tab: HomeHostTab,
  paired: readonly { id: string }[],
  hosts: readonly HostProfile[],
  preferred: readonly HostProfile[]
) {
  const [picked, setPicked] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null | undefined>(undefined)
  const [shown, setShown] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void loadHomeTabHostId(tab).then((hostId) => live && setSaved(hostId))
    return () => {
      live = false
    }
  }, [tab])
  const pick = useCallback(
    (hostId: string): void => {
      setPicked(hostId)
      saveHomeTabHostId(tab, hostId).catch((error: unknown) =>
        console.warn('Home tab desktop could not be saved', error)
      )
    },
    [tab]
  )
  const { host, loading, shownHostId } = resolveHomeTabHost({
    picked,
    saved,
    shown,
    paired,
    hosts,
    preferred
  })
  if (shownHostId !== shown) {
    setShown(shownHostId)
  }
  return { host, loading, pick }
}
