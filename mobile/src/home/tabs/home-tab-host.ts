import type { HostProfile } from '../../host-catalog/host-profile'

export type HomeTabHostChoice = {
  /** Null while `loading` or with no desktop paired. */
  host: HostProfile | null
  /** The saved desktop has not loaded, so showing one now could flip to another once it does. */
  loading: boolean
  /** The shown desktop when it is not saved yet; saving it keeps a later reconnect order from moving the tab. */
  unsavedHostId: string | null
}

/**
 * The desktop a per-desktop Home tab shows: `picked` this session, else `saved` (undefined until
 * storage answers), else the first of `preferred`, the connected desktops by last connection.
 */
export function resolveHomeTabHost(input: {
  picked: string | null
  saved: string | null | undefined
  hosts: readonly HostProfile[]
  preferred: readonly HostProfile[]
}): HomeTabHostChoice {
  const find = (id: string | null | undefined): HostProfile | undefined =>
    id ? input.hosts.find((candidate) => candidate.id === id) : undefined
  const chosen = find(input.picked) ?? find(input.saved)
  if (chosen) {
    return { host: chosen, loading: false, unsavedHostId: null }
  }
  if (input.saved === undefined && input.hosts.length > 0) {
    return { host: null, loading: true, unsavedHostId: null }
  }
  const host = input.preferred[0] ?? input.hosts[0] ?? null
  const unsavedHostId = host && input.preferred.includes(host) ? host.id : null
  return { host, loading: false, unsavedHostId }
}
