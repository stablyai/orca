import type { WindowsClaudeHookHelperCheckReason } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'

type Sink = (reason: WindowsClaudeHookHelperCheckReason) => void
let blocked = false
let postUnsupported = false
let reported = false
let telemetry: Sink = () => {}

export const isWindowsClaudeHookHelperBlocked = (): boolean => blocked
export const isWindowsHookHelperPostSupported = (): boolean => !blocked && !postUnsupported
export const setWindowsClaudeHookHelperBlocked = (value: boolean): void => {
  blocked = value
}
export const setWindowsHookHelperPostUnsupported = (value: boolean): void => {
  postUnsupported = value
}
export const setWindowsClaudeHookHelperTelemetry = (sink: Sink): void => {
  telemetry = sink
}
export function recordWindowsClaudeHookHelperProblem(
  reason: WindowsClaudeHookHelperCheckReason
): void {
  blocked = blocked || reason !== 'timeout'
  if (!reported) {
    reported = true
    try {
      telemetry(reason)
    } catch {
      // Telemetry failure must not block hook installation.
    }
  }
}
