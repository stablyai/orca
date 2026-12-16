import { activityMarkRegistryForStore } from './activity-marks/activity-mark-registry'
import { publishEveryonesActivityMarkChanges } from './activity-marks/teammate-activity-marks'
import { OrcaRuntimeWithPtyForegroundProcessReads } from './runtime-client-state'

/** While no desktop window publishes Agents-list verdicts, orcad answers read state from its own activity marks. */
export abstract class OrcaRuntimeWithWindowlessReadMarks extends OrcaRuntimeWithPtyForegroundProcessReads {
  /** The host's read marks while no window publishes verdicts; null otherwise. */
  readWindowlessReadMarks(): Readonly<Record<string, number>> | null {
    if (this.agentList.read()) {
      return null
    }
    return activityMarkRegistryForStore(this.store)?.marks().acknowledgedAgentsByPaneKey ?? null
  }

  /** The host's Clear cutoffs while no window publishes verdicts; null otherwise. */
  readWindowlessClearMarks(): Readonly<Record<string, number>> | null {
    if (this.agentList.read()) {
      return null
    }
    return activityMarkRegistryForStore(this.store)?.marks().activityClearedAtByPaneKey ?? null
  }

  protected wireActivityMarkChanges(): void {
    publishEveryonesActivityMarkChanges(this.store, (event) => {
      this.emitClientEvent(event)
      if (!event.accountId) {
        this.agentList.noteMarksChanged()
      }
    })
  }
}
