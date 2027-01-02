// Closed-enum, non-throwing telemetry helpers for automatic account switching.
// Never copy movedTo, movedFrom, label, email, account id, path, session id or error text into props.

import { effectiveCutCooldownResetAt } from '#shared/agent-accounts/account-cooldown-codec'
import type {
  TerminalMoveOutcome,
  AutomaticAccountSwitchAttemptProps,
  AutomaticAccountSwitchContinuedReason,
  AutomaticAccountSwitchContinuedResult,
  AutomaticAccountSwitchFailureClass,
  AutomaticAccountSwitchRecoverMsBucket,
  AutomaticAccountSwitchRuntime,
  AutomaticAccountSwitchSurface,
  AutomaticAccountSwitchTelemetryProvider
} from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from '../providers/accounts/automatic-switch-adapter'
import type { AutomaticAccountSwitchSkipReason } from '../providers/accounts/automatic-switch-reason'
import { track } from './client'

const MAX_HOP = 5

/** Both waiting sentences report as the one reason they always had. */
export const toTelemetrySkipReason = (
  reason: Exclude<AutomaticAccountSwitchSkipReason, 'stays-on-profile'>
) => (reason === 'available-cooling-down' ? 'all-cooling-down' : reason)

export function toAutomaticSwitchTelemetryProvider(
  provider: string | undefined
): AutomaticAccountSwitchTelemetryProvider | null {
  if (!provider) {
    return null
  }
  switch (provider) {
    case 'claude':
    case 'codex':
    case 'antigravity':
      return provider
    default:
      return null
  }
}

export function clampAutomaticSwitchHop(hop: number | undefined): number {
  if (hop === undefined || !Number.isFinite(hop) || hop <= 0) {
    return 0
  }
  return Math.min(MAX_HOP, Math.trunc(hop))
}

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
  if (recoverMs < 1_800_000) {
    return '5-30m'
  }
  return '>30m'
}

export function trackIdleAccountReplacement(
  provider: 'claude' | 'codex',
  status: 'spent' | 'healthy' | 'unknown'
): void {
  try {
    track('automatic_account_switch_attempt', {
      provider,
      surface: 'chat',
      idle_replaced: status
    })
  } catch {
    // Telemetry never breaks the switching path.
  }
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
  report: typeof trackAutomaticAccountSwitchAttempt
  surface: AutomaticAccountSwitchSurface
  result: AutomaticAccountSwitchResult | undefined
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
    args.report({
      provider,
      surface: args.surface,
      outcome: 'failed',
      failure_class: args.failureClass ?? 'threw',
      onward: args.onwardFallback,
      hop: 0,
      runtime: args.runtime
    })
    return
  }
  const { result } = args
  if (result && !('reasons' in result)) {
    args.report({
      provider,
      surface: args.surface,
      outcome: 'moved',
      ...(result?.reread && { reread: result.reread }),
      onward: Boolean(result.onward || (result.hop !== undefined && result.hop > 0)),
      hop: clampAutomaticSwitchHop(result.hop),
      runtime: args.runtime
    })
    return
  }
  const firstSkip = result?.reasons[0]
  // Only profile-store agents stay on a profile, and their provider is not reported.
  if (firstSkip && firstSkip.reason !== 'stays-on-profile') {
    const skipReason = toTelemetrySkipReason(firstSkip.reason)
    args.report({
      provider,
      surface: args.surface,
      outcome: 'skipped',
      ...(result?.reread && { reread: result.reread }),
      skip_reason: skipReason,
      ...(skipReason === 'all-cooling-down' && result?.cooldownRoom
        ? { cooldown_room: result.cooldownRoom }
        : {}),
      onward: Boolean(firstSkip.cut.onward || (firstSkip.hop !== undefined && firstSkip.hop > 0)),
      hop: clampAutomaticSwitchHop(firstSkip.hop),
      runtime: args.runtime
    })
    return
  }
  args.report({
    provider,
    surface: args.surface,
    outcome: 'superseded',
    onward: args.onwardFallback,
    hop: 0,
    runtime: args.runtime
  })
}

export async function runTrackedTerminalAccountSwitch(
  provider: string,
  report: typeof trackAutomaticAccountSwitchAttempt,
  run: () => Promise<AutomaticAccountSwitchResult | undefined>
): Promise<AutomaticAccountSwitchResult | undefined> {
  try {
    const result = await run()
    trackAutomaticAccountSwitchAttemptResult({
      provider,
      report,
      surface: 'terminal',
      result,
      onwardFallback: false,
      runtime: 'local'
    })
    return result
  } catch (error) {
    trackAutomaticAccountSwitchAttemptResult({
      provider,
      report,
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
  onwardCause?: AutomaticAccountSwitchAttemptProps['onward_cause']
  result: AutomaticAccountSwitchContinuedResult
  reason?: AutomaticAccountSwitchContinuedReason
  recoverMs?: number
  commandsRunning?: boolean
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
      ...(args.onwardCause && { onward_cause: args.onwardCause }),
      result: args.result,
      ...(args.commandsRunning !== undefined && { commands_running: args.commandsRunning }),
      ...(args.reason && { reason: args.reason }),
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
  hop: number,
  continued: boolean,
  reason: TerminalMoveOutcome['reason'],
  recoverMs: number,
  commandsRunning?: boolean
): void {
  trackAutomaticAccountSwitchContinued({
    provider,
    surface: 'terminal',
    commandsRunning,
    hop,
    result: continued ? 'turn_started' : 'not_continued',
    ...(reason && { reason }),
    ...(continued ? { recoverMs } : {})
  })
}

type PendingContinuation = {
  commandsRunning?: boolean
  provider: string | undefined
  hop: number
  onwardCause?: AutomaticAccountSwitchAttemptProps['onward_cause']
  resetAt: number
  turnEndedAt: number
}

export function continuedReleaseResult(
  keepCut: { signedOut?: unknown } | null | undefined
): AutomaticAccountSwitchContinuedResult {
  if (!keepCut) {
    return 'not_continued'
  }
  if (!keepCut.signedOut) {
    return 'limit_again'
  }
  const cause =
    typeof keepCut.signedOut === 'object' && 'cause' in keepCut.signedOut
      ? (keepCut.signedOut.cause ?? 'signed-out')
      : 'signed-out'
  return cause === 'signed-out'
    ? 'signed_out_onward'
    : cause === 'quota'
      ? 'limit_again'
      : 'not_continued'
}

/** Tracks moved chat cuts until their continuation settles once; cleared with the verdict map. */
export class AutomaticSwitchContinuationTracker {
  private readonly pending = new Map<string, PendingContinuation>()

  constructor(private readonly now: () => number) {}

  noteMoved(
    key: string,
    cut: AutomaticAccountSwitchCut,
    moved: Extract<AutomaticAccountSwitchResult, AutomaticAccountSwitchCut> | undefined
  ): void {
    if (!this.pending.has(key)) {
      this.pending.set(key, {
        commandsRunning: cut.commandsRunning,
        provider: cut.record?.provider ?? moved?.record?.provider,
        hop: moved?.hop ?? 0,
        onwardCause: cut.cut.signedOut ? (cut.cut.signedOut.cause ?? 'signed-out') : undefined,
        resetAt: cut.spentHost ? Infinity : effectiveCutCooldownResetAt(cut.cut, this.now()),
        turnEndedAt: cut.cut.turnEndedAt
      })
    }
  }

  has = (key: string) => this.pending.has(key)

  private take(key: string) {
    const meta = this.pending.get(key)
    this.pending.delete(key)
    return meta && this.now() < meta.resetAt ? meta : undefined
  }

  takeStartReport(key: string, commandsRunning: boolean) {
    const meta = this.take(key)
    if (!meta) {
      return
    }
    let reported = false
    return (result: AutomaticAccountSwitchContinuedResult) => {
      if (reported) {
        return
      }
      reported = true
      this.report(meta, result, commandsRunning)
    }
  }

  emit(
    key: string,
    result: AutomaticAccountSwitchContinuedResult | 'waiting',
    commandsRunning?: boolean
  ): void {
    if (result === 'waiting') {
      return
    }
    const meta = this.take(key)
    if (meta) {
      this.report(meta, result, commandsRunning)
    }
  }

  private report(
    meta: PendingContinuation,
    result: AutomaticAccountSwitchContinuedResult,
    commandsRunning?: boolean
  ) {
    const includeRecover = result === 'turn_started' || result === 'turn_completed'
    trackAutomaticAccountSwitchContinued({
      provider: meta.provider,
      surface: 'chat',
      hop: meta.hop,
      commandsRunning:
        result === 'turn_started' ? (meta.commandsRunning ?? commandsRunning) : commandsRunning,
      ...(meta.onwardCause && { onwardCause: meta.onwardCause }),
      result,
      ...(result === 'failed_other' && { reason: 'continue_failed' }),
      ...(result === 'start_unconfirmed' && { reason: 'start_unconfirmed' }),
      ...(result === 'not_continued' && { reason: 'person_or_newer_work' }),
      ...(includeRecover ? { recoverMs: this.now() - meta.turnEndedAt } : {})
    })
  }

  delete(key: string): void {
    this.pending.delete(key)
  }

  clear(): void {
    this.pending.clear()
  }
}
