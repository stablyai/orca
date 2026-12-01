import {
  getCachedWindowsTerminalCapabilities,
  hasCachedWindowsTerminalCapabilities
} from './windows-terminal-capabilities'
import { readLocalRuntimeGitBashAvailable } from './local-runtime-capabilities'

/** Best known local Git Bash availability without blocking synchronous launch builders. */
export function readLocalGitBashAvailability(): boolean | undefined {
  if (hasCachedWindowsTerminalCapabilities('local')) {
    const cached = getCachedWindowsTerminalCapabilities('local')
    if (cached.hostPlatform !== null) {
      return cached.gitBashAvailable
    }
  }
  return readLocalRuntimeGitBashAvailable()
}
