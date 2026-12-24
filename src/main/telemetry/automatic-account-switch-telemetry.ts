// Closed-enum, non-throwing telemetry helpers for automatic account switching.
// Never copy movedTo, movedFrom, label, email, account id, path, session id or error text into props.

import type {
  AutomaticAccountSwitchAttemptProps,
  AutomaticAccountSwitchContinuedResult,
  AutomaticAccountSwitchFailureClass,
  AutomaticAccountSwitchReason,
  AutomaticAccountSwitchRecoverMsBucket,
  AutomaticAccountSwitchRuntime,
  AutomaticAccountSwitchSurface,
  AutomaticAccountSwitchTelemetryProvider
} from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchOutcome,
  AutomaticAccountSwitchResult
} from '../providers/accounts/automatic-switch-adapter'
import {
  nonMoveAttemptProps,
  readSkipTelemetryReason
} from './automatic-account-switch-limit-telemetry'
import { track } from './client'

const MAX_HOP = 5

export const toAutomaticSwitchTelemetryProvider = (
  provider: string | undefined
): AutomaticAccountSwitchTelemetryProvider | null =>
  provider === 'claude' || provider === 'codex' || provider === 'antigravity' ? provider : null

export const clampAutomaticSwitchHop = (hop: number | undefined): number =>
  hop === undefined || !Number.isFinite(hop) || hop <= 0 ? 0 : Math.min(MAX_HOP, Math.trunc(hop))

export function bucketAutomaticSwitchRecoverMs(
  recoverMs: number
): AutomaticAccountSwitchRecoverMsBucket {
  if (!Number.isFinite(recoverMs) || recoverMs < 10_000) {
    return '<10s'
  }
  if (recoverMs < 60_000) {
    return '10-60s'
  }
  if (recoverMs < 300_000) {
    return '1-5m'
  }
  return recoverMs < 1_800_000 ? '5-30m' : '>30m'
}

export function trackAutomaticAccountSwitchAttempt(
  props: AutomaticAccountSwitchAttemptProps
): void {
  try {
    track('automatic_account_switch_attempt', props)
  } catch {
    // Telemetry never breaks the switching path.
  }
}

export function trackAutomaticAccountSwitchAttemptResult(args: {
  provider: string
  surface: AutomaticAccountSwitchSurface
  result: AutomaticAccountSwitchOutcome | undefined
  failed?: boolean
  failureClass?: AutomaticAccountSwitchFailureClass
  onwardFallback: boolean
  runtime: AutomaticAccountSwitchRuntime
}): void {
  const provider = toAutomaticSwitchTelemetryProvider(args.provider)
  if (!provider) {
    return
  }
  if (args.failed) {
    trackAutomaticAccountSwitchAttempt(
      nonMoveAttemptProps(
        provider,
        args.surface,
        'switch_failed',
        args.onwardFallback,
        0,
        args.runtime,
        undefined,
        args.failureClass ?? 'threw'
      )
    )
    return
  }
  const { result } = args
  if (result && 'stopped' in result) {
    trackAutomaticAccountSwitchAttempt(
      nonMoveAttemptProps(
        provider,
        args.surface,
        result.stopped,
        args.onwardFallback,
        0,
        args.runtime
      )
    )
    return
  }
  if (result && !('reasons' in result)) {
    trackAutomaticAccountSwitchAttempt({
      provider,
      surface: args.surface,
      outcome: 'moved',
      onward: Boolean(result.onward || (result.hop !== undefined && result.hop > 0)),
      hop: clampAutomaticSwitchHop(result.hop),
      runtime: args.runtime
    })
    return
  }
  const skip = result && 'reasons' in result ? result.reasons[0] : undefined
  if (skip && skip.reason !== 'stays-on-profile') {
    trackAutomaticAccountSwitchAttempt(
      nonMoveAttemptProps(
        provider,
        args.surface,
        readSkipTelemetryReason(skip) ?? skip.reason,
        Boolean(skip.cut.onward || (skip.hop !== undefined && skip.hop > 0)),
        clampAutomaticSwitchHop(skip.hop),
        args.runtime,
        skip.reason
      )
    )
    return
  }
  trackAutomaticAccountSwitchAttempt(
    nonMoveAttemptProps(
      provider,
      args.surface,
      'person_or_newer_work',
      args.onwardFallback,
      0,
      args.runtime
    )
  )
}

export async function runTrackedTerminalAccountSwitch(
  provider: string,
  run: () => Promise<AutomaticAccountSwitchOutcome>
): Promise<AutomaticAccountSwitchResult | undefined> {
  try {
    const raw = await run()
    trackAutomaticAccountSwitchAttemptResult({
      provider,
      surface: 'terminal',
      result: raw,
      onwardFallback: false,
      runtime: 'local'
    })
    return 'stopped' in raw ? undefined : raw
  } catch (error) {
    trackAutomaticAccountSwitchAttemptResult({
      provider,
      surface: 'terminal',
      result: undefined,
      failed: true,
      onwardFallback: false,
      runtime: 'local'
    })
    throw error
  }
}

export function trackAutomaticAccountSwitchContinued(args: {
  provider: string | undefined
  surface: AutomaticAccountSwitchSurface
  hop: number | undefined
  result: AutomaticAccountSwitchContinuedResult
  reason?: AutomaticAccountSwitchReason
  recoverMs?: number
}): void {
  const provider = toAutomaticSwitchTelemetryProvider(args.provider)
  if (!provider) {
    return
  }
  try {
    const needsRecover = args.result === 'turn_started' || args.result === 'turn_completed'
    track('automatic_account_switch_continued', {
      provider,
      surface: args.surface,
      hop: clampAutomaticSwitchHop(args.hop),
      result: args.result,
      ...(args.result === 'not_continued' ? { reason: args.reason ?? 'person_or_newer_work' } : {}),
      ...(needsRecover
        ? { recover_ms_bucket: bucketAutomaticSwitchRecoverMs(args.recoverMs ?? 0) }
        : {})
    })
  } catch {
    // Telemetry never breaks the switching path.
  }
}

export function trackTerminalSwitchContinued(
  provider: string,
  result: AutomaticAccountSwitchResult | undefined,
  outcome: { outcome: 'moved'; continued: boolean } | { outcome: 'unmoved' | 'superseded' },
  recoverMs: number
): void {
  const movedResult = result && !('reasons' in result) ? result : undefined
  if (!movedResult && outcome.outcome !== 'moved') {
    return
  }
  const continued = outcome.outcome === 'moved' && outcome.continued
  trackAutomaticAccountSwitchContinued({
    provider,
    surface: 'terminal',
    hop: movedResult?.hop ?? 0,
    result: continued ? 'turn_started' : 'not_continued',
    ...(!continued ? { reason: 'continue_failed' } : {}),
    ...(continued ? { recoverMs } : {})
  })
}

export function continuedReleaseResult(keepCut: { signedOut?: unknown } | null | undefined): {
  result: AutomaticAccountSwitchContinuedResult
  reason?: AutomaticAccountSwitchReason
} {
  if (!keepCut || !keepCut.signedOut) {
    return { result: 'not_continued', reason: 'person_or_newer_work' }
  }
  const cause =
    typeof keepCut.signedOut === 'object' && 'cause' in keepCut.signedOut
      ? (keepCut.signedOut.cause ?? 'signed-out')
      : 'signed-out'
  return cause === 'signed-out'
    ? { result: 'signed_out_onward' }
    : cause === 'quota'
      ? { result: 'limit_again' }
      : { result: 'not_continued', reason: 'continue_failed' }
}

/** Tracks moved chat cuts until their continuation settles once; cleared with the verdict map. */
export class AutomaticSwitchContinuationTracker {
  private readonly pending = new Map<
    string,
    { provider: string | undefined; hop: number; turnEndedAt: number }
  >()
  constructor(private readonly now: () => number) {}
  hasPending = () => this.pending.size > 0
  has = (key: string) => this.pending.has(key)
  noteMoved(
    key: string,
    cut: AutomaticAccountSwitchCut,
    moved: Extract<AutomaticAccountSwitchResult, AutomaticAccountSwitchCut> | undefined
  ): void {
    if (!this.pending.has(key)) {
      this.pending.set(key, {
        provider: cut.record?.provider ?? moved?.record?.provider,
        hop: moved?.hop ?? 0,
        turnEndedAt: cut.cut.turnEndedAt
      })
    }
  }
  emit(
    key: string,
    result: AutomaticAccountSwitchContinuedResult,
    reason?: AutomaticAccountSwitchReason
  ): void {
    const meta = this.pending.get(key)
    if (!meta) {
      return
    }
    this.pending.delete(key)
    const includeRecover = result === 'turn_started' || result === 'turn_completed'
    trackAutomaticAccountSwitchContinued({
      provider: meta.provider,
      surface: 'chat',
      hop: meta.hop,
      result,
      ...(reason ? { reason } : {}),
      ...(includeRecover ? { recoverMs: this.now() - meta.turnEndedAt } : {})
    })
  }
  delete = (key: string) => void this.pending.delete(key)
  clear = () => this.pending.clear()
}
