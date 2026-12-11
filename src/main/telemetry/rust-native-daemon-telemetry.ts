import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import { track } from './client'

export type RustNativeDaemonLaunchProps = EventProps<'rust_native_daemon_launch'>

export function trackRustNativeDaemonLaunch(props: RustNativeDaemonLaunchProps): boolean {
  try {
    return track('rust_native_daemon_launch', props)
  } catch {
    // Telemetry must never interfere with daemon startup.
    return false
  }
}
