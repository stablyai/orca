import { isTelemetryEnabled, trackLegacyJournalRetirement } from '../../../telemetry/client'
import { legacyJournalRetirementSchema } from '#shared/telemetry/schemas/telemetry-legacy-journal-retirement-schema'
import { setLegacyJournalRetirementHost } from './journal-legacy-retirement-outcome'

/** The cleanup reports where it stopped through the usage-event client, which validates every field. */
export function installLegacyJournalRetirementReporting(): void {
  setLegacyJournalRetirementHost({
    report: async (event) => {
      const outcome = trackLegacyJournalRetirement({
        ...legacyJournalRetirementSchema.parse(event),
        runtime: 'local'
      })
      return outcome === 'tracked' || outcome === 'routine_skipped'
    },
    accepting: isTelemetryEnabled
  })
}
