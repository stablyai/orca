import { setupCompletionMarkerPrefix } from '../../../../../shared/agent-launch/startup/setup-completion-marker'

export { buildObservedSetupCommand } from '../../../../../shared/agent-launch/startup/observed-setup-command'

// Room for the prefix, a token and the status.
const SETUP_COMPLETION_CARRY_LENGTH = setupCompletionMarkerPrefix('').length + 96

export function createSetupCompletionScanner(
  completionToken: string,
  onComplete: (exitCode: number) => void
): {
  scan: (data: string) => void
} {
  const expectedPrefix = setupCompletionMarkerPrefix(completionToken)
  let carry = ''
  let completed = false
  return {
    scan(data: string): void {
      if (completed || data.length === 0) {
        return
      }
      const combined = `${carry}${data}`
      const markerIndex = combined.lastIndexOf(expectedPrefix)
      if (markerIndex !== -1) {
        const suffix = combined.slice(markerIndex + expectedPrefix.length)
        const match = suffix.match(/^(-?\d+)\r?\n/)
        if (match) {
          completed = true
          onComplete(Number.parseInt(match[1], 10))
          return
        }
      }
      carry = combined.slice(-SETUP_COMPLETION_CARRY_LENGTH)
    }
  }
}
