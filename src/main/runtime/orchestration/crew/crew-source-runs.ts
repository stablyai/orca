import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationCoordinatorKey } from '../addressing/orchestration-caller-identity'
import type { readCrewRuns } from './crew-query'
import { keepWithinCapacity } from './crew-source-capacity'

type Run = ReturnType<typeof readCrewRuns>[number]
type LegacyOwner = ReturnType<OrchestrationDb['runs']['getLegacyAdoptedRunMailboxOwner']>

type RunReads = {
  runs: (addresses: string[]) => Run[]
  owned: (party: OrchestrationCoordinatorKey, legacyOwner: () => LegacyOwner) => string[]
  legacyOwner: () => LegacyOwner
}

/** Runs by address, the Runs each party owns, and the owner of the adopted legacy mailbox. */
export class CrewSourceRuns {
  private readonly runs = new Map<string, Run>()
  private readonly known = new Set<string>()
  private readonly owned = new Map<string, string[]>()
  private legacy: LegacyOwner | undefined

  constructor(
    private readonly read: RunReads,
    private readonly capacity: () => number
  ) {}

  runInputs(addresses: string[]): Run[] {
    const missing = addresses.filter(
      (address) => address.startsWith('run:') && !this.known.has(address)
    )
    if (missing.length) {
      for (const row of this.read.runs(missing)) {
        this.runs.set(`run:${row.id}`, Object.freeze(row))
      }
      for (const address of missing) {
        this.known.add(address)
      }
    }
    return addresses.flatMap((address) => (this.runs.has(address) ? [this.runs.get(address)!] : []))
  }

  ownedRuns(party: OrchestrationCoordinatorKey): string[] {
    const key = JSON.stringify([party.terminalHandle, party.orcaSessionId, party.paneKey])
    return (
      this.owned.get(key) ??
      keepWithinCapacity(
        this.owned,
        key,
        this.read.owned(party, () => this.legacyOwner()),
        this.capacity
      )
    )
  }

  legacyOwner(): LegacyOwner {
    return this.legacy === undefined ? (this.legacy = this.read.legacyOwner()) : this.legacy
  }
}
