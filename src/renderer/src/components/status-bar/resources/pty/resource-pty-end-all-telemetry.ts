import { track } from '@/diagnostics/telemetry/telemetry'
import {
  TERMINAL_END_ALL_FAILED_REASONS,
  TERMINAL_END_ALL_SOME_LEFT_REASONS,
  type TerminalEndAllFailedReason,
  type TerminalEndAllSomeLeftReason
} from '../../../../../../shared/telemetry/schemas/telemetry-end-all-sent-request-event-schemas'
import {
  isPtyFencedTerminationUnverifiableCause,
  type PtyFencedTerminationOutcome
} from '../../../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'

export type EndAllTelemetryOptions = { askedFirst: boolean }

export type EndAllTelemetryTracker = {
  record: (outcome: PtyFencedTerminationOutcome | 'ipc_error') => void
  emit: () => void
}

const SOME_LEFT_BY_REASON: Record<
  'claimed' | 'running_work' | 'attached',
  TerminalEndAllSomeLeftReason
> = {
  claimed: 'agent_running',
  running_work: 'work_started',
  attached: 'open_elsewhere'
}

const pick = <T extends string>(cur: T | null, next: T, order: readonly T[]): T =>
  cur === null || order.indexOf(next) < order.indexOf(cur) ? next : cur

export function createEndAllTelemetryTracker(askedFirst: boolean): EndAllTelemetryTracker {
  let failed: TerminalEndAllFailedReason | null = null
  let someLeft: TerminalEndAllSomeLeftReason | null = null
  let emitted = false
  return {
    record(outcome) {
      if (outcome === 'ipc_error') {
        failed = pick(failed, 'host_no_answer', TERMINAL_END_ALL_FAILED_REASONS)
        return
      }
      if (outcome.outcome !== 'refused' || outcome.reason === 'replaced') {
        return
      }
      if (outcome.reason === 'unsupported' || outcome.reason === 'unverifiable') {
        const reason =
          outcome.reason === 'unsupported'
            ? 'not_supported'
            : isPtyFencedTerminationUnverifiableCause(outcome.cause)
              ? outcome.cause
              : 'not_confirmed'
        failed = pick(failed, reason, TERMINAL_END_ALL_FAILED_REASONS)
        return
      }
      someLeft = pick(
        someLeft,
        SOME_LEFT_BY_REASON[outcome.reason],
        TERMINAL_END_ALL_SOME_LEFT_REASONS
      )
    },
    emit() {
      if (emitted) {
        return
      }
      emitted = true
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
