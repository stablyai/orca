import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'

export type CodexServerMode = EventProps<'codex_server_launched'>['mode']
export type CodexServerFallbackReason = NonNullable<EventProps<'codex_server_launched'>['reason']>
export type CodexSharedServerProblemReason = EventProps<'codex_shared_server_problem'>['reason']

let launchTelemetry:
  | ((mode: CodexServerMode, reason?: CodexServerFallbackReason) => void)
  | undefined
let problemTelemetry: ((reason: CodexSharedServerProblemReason) => void) | undefined

export function setCodexServerLaunchTelemetry(
  tracker: ((mode: CodexServerMode, reason?: CodexServerFallbackReason) => void) | undefined
): void {
  launchTelemetry = tracker
}

export function reportCodexServerLaunch(
  mode: CodexServerMode,
  reason?: CodexServerFallbackReason
): void {
  try {
    launchTelemetry?.(mode, reason)
  } catch (error) {
    console.warn('[codex-app-server] failed to record launch mode', error)
  }
}

export function setCodexSharedServerProblemTelemetry(
  tracker: ((reason: CodexSharedServerProblemReason) => void) | undefined
): void {
  problemTelemetry = tracker
}

export function reportCodexSharedServerProblem(reason: CodexSharedServerProblemReason): void {
  try {
    problemTelemetry?.(reason)
  } catch (error) {
    console.warn('[codex-app-server] failed to record shared server problem', error)
  }
}
