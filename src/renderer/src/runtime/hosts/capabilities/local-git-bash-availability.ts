import { getCachedWindowsTerminalCapabilitiesEntry } from './windows-terminal-capabilities'
import { readLocalRuntimeGitBashObservation } from './local-runtime-capabilities'

/** Best known local Git Bash availability without blocking synchronous launch builders. */
export function readLocalGitBashAvailability(): boolean | undefined {
  const runtime = readLocalRuntimeGitBashObservation()
  const terminal = getCachedWindowsTerminalCapabilitiesEntry('local')
  const hasTerminal = terminal !== null && terminal.capabilities.hostPlatform !== null
  if (
    hasTerminal &&
    (runtime.available === undefined || terminal.loadedAt >= (runtime.observedAt ?? 0))
  ) {
    return terminal.capabilities.gitBashAvailable
  }
  return runtime.available
}
