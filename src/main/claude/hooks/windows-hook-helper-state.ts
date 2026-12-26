import type { WindowsClaudeHookHelperCheckReason } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'

type Sink = (reason: WindowsClaudeHookHelperCheckReason) => void
let blocked = false
let reported = false
let telemetry: Sink = () => {}

export const isWindowsClaudeHookHelperBlocked = (): boolean => blocked
export const setWindowsClaudeHookHelperBlocked = (value: boolean): void => {
  blocked = value
}
export const setWindowsClaudeHookHelperTelemetry = (sink: Sink): void => {
  telemetry = sink
}
export function reportWindowsClaudeHookHelperProblem(
  reason: WindowsClaudeHookHelperCheckReason
): void {
  if (!reported) {
    reported = true
    try {
      telemetry(reason)
    } catch {
      // Telemetry failure must not block hook installation.
    }
  }
}
export function recordWindowsClaudeHookHelperProblem(
  reason: WindowsClaudeHookHelperCheckReason
): void {
  blocked = blocked || reason !== 'timeout'
  reportWindowsClaudeHookHelperProblem(reason)
}
