import { isTelemetryEnabled, onTelemetryOptIn, track } from '../../../telemetry/client'
import { legacyJournalRetirementSchema } from '../../../../shared/telemetry/schemas/telemetry-legacy-journal-retirement-schema'

export function observeRemoteLegacyJournalRetirement(
  claim: (runtimeId: string) => Promise<unknown>,
  isCurrent: () => boolean
): { available: (runtimeId: string) => void; close: () => void } {
  let stopWaiting: (() => void) | undefined
  let closed = false
  let pendingRuntimeId: string | undefined
  const stop = (): void => {
    stopWaiting?.()
    stopWaiting = undefined
  }
  const tryClaim = async (): Promise<void> => {
    if (closed || !isCurrent() || !pendingRuntimeId || !isTelemetryEnabled()) {
      return
    }
    stop()
    const runtimeId = pendingRuntimeId
    pendingRuntimeId = undefined
    try {
      const value = await claim(runtimeId)
      if (!closed && isCurrent() && isTelemetryEnabled()) {
        const event = legacyJournalRetirementSchema.safeParse(value)
        if (event.success) {
          track('legacy_journal_retirement', event.data)
        }
      }
    } catch {
      // An unavailable host or disabled telemetry must not interrupt client events.
    }
  }
  return {
    available: (runtimeId) => {
      if (closed) {
        return
      }
      pendingRuntimeId = runtimeId
      if (isTelemetryEnabled()) {
        void tryClaim()
      } else {
        stopWaiting ??= onTelemetryOptIn(() => void tryClaim())
      }
    },
    close: () => {
      closed = true
      stop()
    }
  }
}
