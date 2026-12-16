import { activityMarkRegistryForStore } from './activity-marks/activity-mark-registry'
import { publishEveryonesActivityMarkChanges } from './activity-marks/teammate-activity-marks'
import { OrcaRuntimeWithPtyForegroundProcessReads } from './runtime-client-state'
import type { ActivityMarks } from '../../../shared/agent-status/activity-marks/activity-mark-patch'

/** While no desktop window publishes Agents-list verdicts, orcad answers read state from its own activity marks. */
export abstract class OrcaRuntimeWithWindowlessReadMarks extends OrcaRuntimeWithPtyForegroundProcessReads {
  /** The host's activity marks while no window publishes verdicts; null otherwise. */
  readWindowlessMarks(): ActivityMarks | null {
    if (this.agentList.read()) {
      return null
    }
    return activityMarkRegistryForStore(this.store)?.marks() ?? null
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
