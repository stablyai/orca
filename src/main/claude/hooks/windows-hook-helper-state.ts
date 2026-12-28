import type {
  WindowsClaudeHookHelperCheckReason,
  WindowsHookHelperCheckProgram
} from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'

type Sink = (
  reason: WindowsClaudeHookHelperCheckReason,
  program: WindowsHookHelperCheckProgram
) => void
let blocked = false
const reported = new Set<WindowsHookHelperCheckProgram>()
let telemetry: Sink = () => {}

export const isWindowsClaudeHookHelperBlocked = (): boolean => blocked
export const setWindowsClaudeHookHelperBlocked = (value: boolean): void => {
  blocked = value
}
export const setWindowsClaudeHookHelperTelemetry = (sink: Sink): void => {
  telemetry = sink
}
export function reportWindowsClaudeHookHelperProblem(
  reason: WindowsClaudeHookHelperCheckReason,
  program: WindowsHookHelperCheckProgram = 'claude'
): void {
  if (!reported.has(program)) {
    reported.add(program)
    try {
      telemetry(reason, program)
    } catch {
      // Telemetry failure must not block hook installation.
    }
  }
}
export function recordWindowsClaudeHookHelperProblem(
  reason: WindowsClaudeHookHelperCheckReason
): void {
  blocked = blocked || reason !== 'timeout'
  reportWindowsClaudeHookHelperProblem(reason, 'claude')
}
export const resetWindowsHookHelperTelemetryForTesting = (): void => {
  reported.clear()
}
