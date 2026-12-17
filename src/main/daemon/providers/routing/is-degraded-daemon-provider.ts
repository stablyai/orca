import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { DegradedDaemonPtyProvider } from './degraded-daemon-pty-provider'

// Inspect the installed provider without loading the fallback implementation on healthy boots.
export function isDegradedDaemonProvider(
  provider: IPtyProvider | null | undefined
): provider is DegradedDaemonPtyProvider {
  return provider != null && 'isDegraded' in provider && provider.isDegraded === true
}
