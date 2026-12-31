import type { AppImageCopyProblem } from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { track } from './client'
import { registerEventSamplingSessionReset } from './event-sampling'

let reported = false
registerEventSamplingSessionReset(() => {
  reported = false
})

export function trackAppImageCopyMissing(problem: AppImageCopyProblem | null): void {
  if (!problem || reported) {
    return
  }
  try {
    reported = track('appimage_copy_missing', { problem })
  } catch {
    // Telemetry must never interfere with daemon startup.
  }
}
