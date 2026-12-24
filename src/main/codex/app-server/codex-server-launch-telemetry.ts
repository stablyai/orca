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

export const MAX_CODEX_SERVER_STARTS_PER_MODE = 10

export type CodexServerProblemReportOptions = {
  counted?: boolean
}

let launchTelemetry:
  | ((mode: CodexServerMode, reason?: CodexServerFallbackReason) => void)
  | undefined
type StartedTracker = (mode: CodexServerMode, relayed: boolean) => boolean
let startedTelemetry: StartedTracker | undefined
const startedCounts = new Map<CodexServerMode, number>()
type ProblemTracker = (
  reason: CodexSharedServerProblemReason,
  facts: CodexSharedServerProblemFacts,
  options?: CodexServerProblemReportOptions
) => void
let problemTelemetry: ProblemTracker | undefined

export function dedupeCodexSharedServerProblemTelemetry(
  isEnabled: () => boolean,
  track: (props: ProblemProps) => boolean
): ProblemTracker {
  const tracked = new Set<string>()
  return (reason, facts, options) => {
    if (!isEnabled()) {
      return
    }
    const skipDedupe = options?.counted === true && facts.props.stage === 'running'
    const key = `${reason}:${facts.props.stage}`
    if (!skipDedupe) {
      if (tracked.has(key)) {
        return
      }
      tracked.add(key)
    }
    void facts
      .readAuthMode()
      .then((auth_mode) => {
        if (!track({ reason, ...facts.props, auth_mode }) && !skipDedupe) {
          tracked.delete(key)
        }
      })
      .catch(() => {
        if (!skipDedupe) {
          tracked.delete(key)
        }
      })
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

export function setCodexServerStartedTelemetry(tracker: StartedTracker | undefined): void {
  startedTelemetry = tracker
  startedCounts.clear()
}

export function reportCodexServerStarted(mode: CodexServerMode, relayed: boolean): boolean {
  if (!startedTelemetry) {
    return false
  }
  const count = startedCounts.get(mode) ?? 0
  if (count >= MAX_CODEX_SERVER_STARTS_PER_MODE) {
    return false
  }
  try {
    if (!startedTelemetry(mode, relayed)) {
      return false
    }
    startedCounts.set(mode, count + 1)
    return true
  } catch (error) {
    console.warn('[codex-app-server] failed to record server start', error)
    return false
  }
}

export function setCodexSharedServerProblemTelemetry(tracker: ProblemTracker | undefined): void {
  problemTelemetry = tracker
}

export function reportCodexSharedServerProblem(
  reason: CodexSharedServerProblemReason,
  facts: CodexSharedServerProblemFacts,
  options?: CodexServerProblemReportOptions
): void {
  try {
    problemTelemetry?.(reason, facts, options)
  } catch (error) {
    console.warn('[codex-app-server] failed to record shared server problem', error)
  }
}
