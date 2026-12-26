import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'
import { track } from '../../telemetry/client'

type GuestHelperEvent = EventProps<'guest_helper_runtime'>

const reported = new Set<string>()

/** Once per host, phase, helper and outcome in one app start. `hostKey` itself is never sent. */
export function trackGuestHelperOnce(hostKey: string, event: GuestHelperEvent): void {
  const key = JSON.stringify([
    hostKey,
    event.phase,
    'helper' in event ? event.helper : '',
    'runtime' in event ? event.runtime : 'reason' in event ? event.reason : '',
    'ok' in event ? event.ok : ''
  ])
  if (!reported.has(key)) {
    reported.add(key)
    track('guest_helper_runtime', event)
  }
}
