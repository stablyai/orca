import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { track } from './client'
import { registerEventSamplingSessionReset } from './event-sampling'

export const SLOW_PROCESS_START_THRESHOLD_MS = 4_000

type SlowProcessStartProps = EventProps<'slow_process_start'>
export type SlowProcessStartProgram = SlowProcessStartProps['program']
export type SlowProcessStartOutcome = SlowProcessStartProps['outcome']

const reportedPrograms = new Set<SlowProcessStartProgram>()
registerEventSamplingSessionReset(() => reportedPrograms.clear())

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
  program: SlowProcessStartProgram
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
