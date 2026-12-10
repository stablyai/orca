import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'

export type CodexServerMode = EventProps<'codex_server_launched'>['mode']
export type CodexServerFallbackReason = NonNullable<EventProps<'codex_server_launched'>['reason']>
export type CodexSharedServerProblemReason = EventProps<'codex_shared_server_problem'>['reason']
type ProblemProps = EventProps<'codex_shared_server_problem'>
export type CodexSharedServerProblemStage = NonNullable<ProblemProps['stage']>
export type CodexSharedServerProblemFacts = {
  props: Omit<ProblemProps, 'reason' | 'auth_mode' | 'stage'> & {
    stage: CodexSharedServerProblemStage
  }
  readAuthMode: () => Promise<NonNullable<ProblemProps['auth_mode']>>
}

let launchTelemetry:
  | ((mode: CodexServerMode, reason?: CodexServerFallbackReason) => void)
  | undefined
type ProblemTracker = (
  reason: CodexSharedServerProblemReason,
  facts: CodexSharedServerProblemFacts
) => void
let problemTelemetry: ProblemTracker | undefined

export function dedupeCodexSharedServerProblemTelemetry(
  isEnabled: () => boolean,
  track: (props: ProblemProps) => boolean
): ProblemTracker {
  const tracked = new Set<string>()
  return (reason, facts) => {
    const key = `${reason}:${facts.props.stage}`
    if (tracked.has(key) || !isEnabled()) {
      return
    }
    tracked.add(key)
    void facts
      .readAuthMode()
      .then((auth_mode) => {
        if (!track({ reason, ...facts.props, auth_mode })) {
          tracked.delete(key)
        }
      })
      .catch(() => tracked.delete(key))
  }
}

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

export function setCodexSharedServerProblemTelemetry(tracker: ProblemTracker | undefined): void {
  problemTelemetry = tracker
}

export function reportCodexSharedServerProblem(
  reason: CodexSharedServerProblemReason,
  facts: CodexSharedServerProblemFacts
): void {
  try {
    problemTelemetry?.(reason, facts)
  } catch (error) {
    console.warn('[codex-app-server] failed to record shared server problem', error)
  }
}
