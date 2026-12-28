import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { JOURNAL_SQL_READER_HOST_NAME } from '../native-chat/agent-session-journal/sql-reader/journal-sql-reader-host-name'
import { HEAVY_WORKER_HOST_NAME } from '../utility-worker-host/heavy-worker-host-name'
import { track } from './client'
import { registerEventSamplingSessionReset } from './event-sampling'

export const SLOW_PROCESS_START_THRESHOLD_MS = 4_000

type SlowProcessStartProps = EventProps<'slow_process_start'>
export type SlowProcessStartOutcome = SlowProcessStartProps['outcome']

const reportedPrograms = new Set<SlowProcessStartProps['program']>()
registerEventSamplingSessionReset(() => reportedPrograms.clear())

export function slowProcessStartProgramForUtilityHost(
  serviceName: string
): SlowProcessStartProps['program'] {
  return serviceName === JOURNAL_SQL_READER_HOST_NAME
    ? 'chat_reader'
    : serviceName === HEAVY_WORKER_HOST_NAME
      ? 'heavy_worker'
      : 'runtime_other'
}

export function slowProcessStartDurationBucket(
  durationMs: number
): SlowProcessStartProps['duration'] {
  return durationMs < 10_000
    ? '4s_10s'
    : durationMs < 30_000
      ? '10s_30s'
      : durationMs < 60_000
        ? '30s_60s'
        : 'gte_60s'
}

export function trackSlowProcessStart(args: {
  program: SlowProcessStartProps['program']
  thread: SlowProcessStartProps['thread']
  outcome: SlowProcessStartOutcome
  durationMs: number
}): boolean {
  if (
    !Number.isFinite(args.durationMs) ||
    args.durationMs < SLOW_PROCESS_START_THRESHOLD_MS ||
    reportedPrograms.has(args.program)
  ) {
    return false
  }
  try {
    const accepted = track('slow_process_start', {
      program: args.program,
      thread: args.thread,
      outcome: args.outcome,
      duration: slowProcessStartDurationBucket(args.durationMs)
    })
    if (accepted) {
      reportedPrograms.add(args.program)
    }
    return accepted
  } catch {
    // Telemetry must never interfere with process startup.
    return false
  }
}
