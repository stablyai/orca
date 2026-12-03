import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'

export type CodexServerMode = EventProps<'codex_server_launched'>['mode']

let telemetry: ((mode: CodexServerMode) => void) | undefined

export function setCodexServerLaunchTelemetry(tracker: (mode: CodexServerMode) => void): void {
  telemetry = tracker
}

export function reportCodexServerLaunch(mode: CodexServerMode): void {
  try {
    telemetry?.(mode)
  } catch (error) {
    console.warn('[codex-app-server] failed to record launch mode', error)
  }
}
