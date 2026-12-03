// A host that stops answering is not proof its agents left: keep its last reliable residents, marked unknown.
import type { HotelResident } from './hotel-residents'

export type HotelHostSnapshot = { residents: readonly HotelResident[]; observedAt: number }

export function retainUnavailableHostResidents(args: {
  current: readonly HotelResident[]
  snapshots: ReadonlyMap<string, HotelHostSnapshot>
  /** Hosts the window still lists, with whether each answers now. */
  hosts: ReadonlyMap<string, boolean>
  now: number
}): { residents: HotelResident[]; snapshots: Map<string, HotelHostSnapshot> } {
  const byHost = new Map<string, HotelResident[]>()
  for (const resident of args.current) {
    const list = byHost.get(resident.hostId)
    if (list) {
      list.push(resident)
    } else {
      byHost.set(resident.hostId, [resident])
    }
  }
  const residents: HotelResident[] = []
  const snapshots = new Map<string, HotelHostSnapshot>()
  const hostIds = new Set([...byHost.keys(), ...args.hosts.keys()])
  for (const hostId of hostIds) {
    const current = byHost.get(hostId) ?? []
    const available = args.hosts.get(hostId)
    if (available !== false) {
      // An answering host (or one the catalog no longer lists) is shown as observed now.
      residents.push(...current)
      if (available === true) {
        snapshots.set(hostId, { residents: current, observedAt: args.now })
      }
      continue
    }
    const snapshot = args.snapshots.get(hostId)
    const present = new Set(current.map((resident) => resident.key))
    residents.push(...current)
    if (snapshot) {
      for (const resident of snapshot.residents) {
        if (!present.has(resident.key)) {
          residents.push({
            ...resident,
            state: 'unknown',
            reason: 'disconnected',
            retainedSince: resident.retainedSince ?? snapshot.observedAt
          })
        }
      }
      snapshots.set(hostId, snapshot)
    }
  }
  return { residents, snapshots }
}
