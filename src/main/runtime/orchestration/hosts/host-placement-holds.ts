import { noteRoomFreed } from './host-placement-wait'
import type { PlacementCandidate } from '../../../../shared/orchestration/hosts/host-placement'
import type { WorkNeeds } from '../../../../shared/orchestration/hosts/host-resources-contract'

/** One start placed but not yet recorded on its host, with what it declared it needs. */
export type PlacementHold = {
  id: number
  key: string | undefined
  needs: WorkNeeds | undefined
  /** The projects a per-project limit counts it under. */
  projectKeys?: readonly string[]
}

// Starts placed but not yet recorded on their host; counted as load and by their needs, so two
// concurrent starts never both take a host's last place or the same free GiB from one report.
// Dropped once the start settled either way.
const inFlight = new Map<string, PlacementHold[]>()
let nextId = 1
let placing: Promise<unknown> = Promise.resolve()

export const NO_HOLD = (): void => undefined

/** Holds a place (and the start's needs) on the host until the returned release runs (once). */
export function holdHost(
  environmentId: string,
  hold: { key?: string; needs?: WorkNeeds; projectKeys?: readonly string[] } = {}
): () => void {
  const entry: PlacementHold = {
    id: nextId++,
    key: hold.key,
    needs: hold.needs,
    projectKeys: hold.projectKeys
  }
  inFlight.set(environmentId, [...(inFlight.get(environmentId) ?? []), entry])
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    noteRoomFreed()
    const left = (inFlight.get(environmentId) ?? []).filter((h) => h.id !== entry.id)
    if (left.length > 0) {
      inFlight.set(environmentId, left)
    } else {
      inFlight.delete(environmentId)
    }
  }
}

/** Starts in flight to this host now. */
export function heldPlaces(environmentId: string): number {
  return inFlight.get(environmentId)?.length ?? 0
}

/** The holds on this host now, for its commitments. */
export function hostHolds(environmentId: string): readonly PlacementHold[] {
  return inFlight.get(environmentId) ?? []
}

/** Every hold now, on any host. */
export function allHolds(): readonly PlacementHold[] {
  return [...inFlight.values()].flat()
}

/** The hosts with the starts still in flight to them counted as their load. */
export function withInFlight(hosts: readonly PlacementCandidate[]): PlacementCandidate[] {
  return hosts.map((host) => ({
    ...host,
    load: host.load + heldPlaces(host.environmentId)
  }))
}

/** One placement decides at a time, so each sees the holds of those before it. */
export function serializedPlacement<T>(step: () => Promise<T>): Promise<T> {
  const next = placing.then(step, step)
  placing = next.catch(() => undefined)
  return next
}
