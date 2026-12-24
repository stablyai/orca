import { track } from '@/diagnostics/telemetry/telemetry'
import * as schemas from '../../../../../../shared/telemetry/schemas/telemetry-end-all-sent-request-event-schemas'
import {
  isPtyFencedTerminationUnverifiableCause,
  type PtyFencedTerminationOutcome
} from '../../../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'

const SOME_LEFT = {
  claimed: 'agent_running',
  running_work: 'work_started',
  attached: 'open_elsewhere'
} as const

const pick = <T extends string>(cur: T | null, next: T, order: readonly T[]): T =>
  cur === null || order.indexOf(next) < order.indexOf(cur) ? next : cur

export function createEndAllTelemetryTracker(askedFirst: boolean) {
  let failed: schemas.TerminalEndAllFailedReason | null = null
  let someLeft: schemas.TerminalEndAllSomeLeftReason | null = null
  return {
    record(outcome: PtyFencedTerminationOutcome | 'ipc_error') {
      if (outcome === 'ipc_error') {
        failed = pick(failed, 'host_no_answer', schemas.TERMINAL_END_ALL_FAILED_REASONS)
      } else if (outcome.outcome === 'refused' && outcome.reason !== 'replaced') {
        if (outcome.reason === 'unsupported' || outcome.reason === 'unverifiable') {
          const reason =
            outcome.reason === 'unsupported'
              ? 'not_supported'
              : isPtyFencedTerminationUnverifiableCause(outcome.cause)
                ? outcome.cause
                : 'not_confirmed'
          failed = pick(failed, reason, schemas.TERMINAL_END_ALL_FAILED_REASONS)
        } else {
          someLeft = pick(
            someLeft,
            SOME_LEFT[outcome.reason],
            schemas.TERMINAL_END_ALL_SOME_LEFT_REASONS
          )
        }
      }
    },
    emit() {
      track(
        'terminal_end_all_finished',
        failed
          ? { result: 'failed', reason: failed, asked_first: askedFirst }
          : someLeft
            ? { result: 'some_left', reason: someLeft, asked_first: askedFirst }
            : { result: 'all_ended', asked_first: askedFirst }
      )
    }
  }
}

export function trackTerminalEndAllNotStarted(rereading: boolean, askedFirst: boolean): void {
  track('terminal_end_all_finished', {
    result: 'not_started',
    reason: rereading ? 'list_refreshing' : 'list_unreadable',
    asked_first: askedFirst
  })
}
