import type { CrewFacet, CrewInvalidation, CrewRelevance } from './crew-changes'
import { readMovedCrewGraphIdentity, type CrewGraphIdentity } from './crew-graph-identity'
import type { CrewReadDependencies } from './crew-read-dependencies'
import type { CrewWakeSkips } from './crew-wake-admission'
import type { CrewHostDerivation } from './crew-host-derivation'
import { applyCrewAssignmentPatches, recordCrewInvalidation } from './crew-read-model-host-refresh'

const STALE_CAP = 4096

export class CrewReadInvalidations {
  readonly dirty = new Set<CrewFacet>()
  private readonly renamed = new Set<string>()
  private readonly trafficAddresses = new Set<string>()
  private broadTraffic = false
  private readonly stale = new Set<string>()
  private readonly staleParties = new Set<string>()
  private readonly stalePartyLeaves = new Set<string>()
  private readonly staleTraffic = new Set<string>()
  private staleTrafficBroad = false
  private readonly joinChecked = new Set<string>()
  private readonly patches = new Set<string>()

  readonly recordWrites: Pick<CrewWakeSkips, 'patch' | 'stale' | 'parties' | 'traffic'> = {
    patch: (id) => this.patches.add(id),
    stale: (id) => (this.stale.size < STALE_CAP ? this.stale.add(id) : this.dirty.add('topology')),
    parties: (parties) => {
      for (const party of parties) {
        if (this.staleParties.size >= STALE_CAP) {
          this.dirty.add('topology')
          break
        }
        this.staleParties.add(party)
        this.stalePartyLeaves.add(party.slice(party.indexOf(':') + 1))
      }
    },
    traffic: (addresses) => {
      if (!addresses) {
        this.staleTrafficBroad = true
        return
      }
      for (const address of addresses) {
        if (this.staleTraffic.size >= STALE_CAP) {
          this.staleTrafficBroad = true
          break
        }
        this.staleTraffic.add(address)
      }
    }
  }

  admit(facets: CrewInvalidation): void {
    this.broadTraffic =
      recordCrewInvalidation(facets, this.renamed, this.trafficAddresses, this.dirty) ||
      this.broadTraffic
  }

  drain() {
    const dirty = new Set(this.dirty)
    const renamed = new Set(this.renamed)
    const trafficAddresses = this.broadTraffic ? undefined : new Set(this.trafficAddresses)
    this.clearAdmitted()
    return { dirty, renamed, trafficAddresses }
  }

  applyPatches(host: CrewHostDerivation | undefined, dirty: Set<CrewFacet>) {
    const patched = applyCrewAssignmentPatches(host, this.patches, dirty)
    this.patches.clear()
    return patched
  }

  refreshSkippedTraffic(invalidate: (addresses?: ReadonlySet<string>) => void): void {
    if (this.staleTraffic.size > 0 || this.staleTrafficBroad) {
      invalidate(this.staleTrafficBroad ? undefined : this.staleTraffic)
      this.staleTraffic.clear()
      this.staleTrafficBroad = false
    }
  }

  showsSkippedWrite(address: string, shown: CrewRelevance): boolean {
    return (
      (this.stale.size > 0 && shown.dispatches.values().some((id) => this.stale.has(id))) ||
      (this.staleParties.size > 0 &&
        (this.staleParties.has(address) ||
          [shown.runs, shown.sessions, shown.handles, shown.panes].some((keys) =>
            keys.values().some((key) => this.staleParties.has(key))
          ) ||
          shown.leaves.values().some((leaf) => this.stalePartyLeaves.has(leaf))))
    )
  }

  probeIdentity(
    address: string,
    shown: CrewRelevance,
    graphIdentity: CrewGraphIdentity,
    subscribed: boolean,
    readDependencies: () => CrewReadDependencies
  ) {
    // One-shot readers have no subscription relevance to remember their identity check.
    if (!subscribed) {
      if (this.joinChecked.has(address)) {
        return undefined
      }
      this.joinChecked.add(address)
    }
    return readMovedCrewGraphIdentity(graphIdentity, shown, address, readDependencies())
  }

  rebuilt(): void {
    this.stale.clear()
    this.staleParties.clear()
    this.stalePartyLeaves.clear()
    this.staleTraffic.clear()
    this.staleTrafficBroad = false
    this.joinChecked.clear()
  }

  release(): void {
    this.clearAdmitted()
    this.rebuilt()
    this.patches.clear()
  }

  private clearAdmitted(): void {
    this.dirty.clear()
    this.renamed.clear()
    this.trafficAddresses.clear()
    this.broadTraffic = false
  }
}
