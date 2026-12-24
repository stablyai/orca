// Closed-enum, non-throwing telemetry helpers for usage-limit denominator and setting changes.
// Never include account emails, ids, display names, paths, session/thread ids, prompt or error text.

import { effectiveCutCooldownResetAt } from '../../shared/agent-accounts/account-cooldown-codec'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { HostUsageLimitCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
  AutomaticSwitchStop
} from '../providers/accounts/automatic-switch-adapter'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  shownUsageLimitSwitchReason,
  type AgentSessionUsageLimitSwitchReason
} from '../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-switch-reason'
import type {
  AutomaticAccountSwitchAttemptProps,
  AutomaticAccountSwitchReason,
  AutomaticAccountSwitchRuntime,
  AutomaticAccountSwitchSurface,
  AutomaticAccountSwitchingSettingSource
} from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import {
  clampAutomaticSwitchHop,
  trackAutomaticAccountSwitchAttempt,
  toAutomaticSwitchTelemetryProvider
} from './automatic-account-switch-telemetry'
import { track } from './client'

export function trackAutomaticAccountSwitchLimitReached(args: {
  provider: string | undefined
  surface: AutomaticAccountSwitchSurface
  runtime: AutomaticAccountSwitchRuntime
  automaticSwitchingEnabled: boolean
}): void {
  const provider = toAutomaticSwitchTelemetryProvider(args.provider)
  if (!provider) {
    return
  }
  try {
    track('automatic_account_switch_limit_reached', {
      provider,
      surface: args.surface,
      runtime: args.runtime,
      automatic_switching_enabled: args.automaticSwitchingEnabled
    })
  } catch {
    // Telemetry never breaks limit detection or switching.
  }
}

type Limit = {
  provider: string | undefined
  runtime: AutomaticAccountSwitchRuntime
  reported?: boolean
  resetAt?: number
  external?: boolean
  last?: AutomaticAccountSwitchAttemptProps['previous']
  outcome?: AutomaticAccountSwitchAttemptProps['outcome']
  movedHop?: number
  /** The reason clients were last told, so a change publishes once. */
  shown?: AgentSessionUsageLimitSwitchReason
} & (
  | { surface: 'chat'; switchingOn: () => boolean }
  | { surface: 'terminal'; automaticSwitchingEnabled: boolean }
)
// Why 2048: a limit evicted while its chat still waits is reported, and published, again.
const DEFAULT_MAX_DEDUPED_LIMIT_KEYS = 2048

function shownReasonOf(limit: Limit, now: number): AgentSessionUsageLimitSwitchReason | undefined {
  return limit.surface === 'chat' && limit.switchingOn() && now < (limit.resetAt ?? Infinity)
    ? shownUsageLimitSwitchReason(limit.last)
    : undefined
}

/** Bounded FIFO deduper so each (run, limit event) emits at most once without unbounded growth. */
export class AutomaticSwitchLimitReachedDeduper {
  private readonly seen = new Map<string, Limit>()

  /** Told when the reason a chat shows for staying on its account changes or ends. */
  onShownReasonChange?: (sessionId: string) => void

  constructor(private readonly maxEntries = DEFAULT_MAX_DEDUPED_LIMIT_KEYS) {}

  /** Why this chat's cut stayed on its account: gone once the limit resets, the chat moves, a
   *  newer decision names nothing, or switching is off. */
  shownReason(
    id: string,
    turnItemId: string,
    now: number
  ): AgentSessionUsageLimitSwitchReason | undefined {
    const limit = this.seen.get(`chat:${id}:${turnItemId}`)
    return limit && shownReasonOf(limit, now)
  }

  emitOnce(key: string, args: Limit): void {
    const prior = this.seen.get(key)
    if (prior) {
      if (!prior.reported) {
        this.reportLimit(prior)
      }
      return
    }
    if (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.keys().next().value
      if (oldest !== undefined) {
        this.seen.delete(oldest)
      }
    }
    this.seen.set(key, args)
    this.reportLimit(args)
  }

  private reportLimit(limit: Limit): boolean {
    if (limit.surface === 'chat' && !limit.switchingOn()) {
      return false
    }
    if (!limit.reported) {
      limit.reported = true
      trackAutomaticAccountSwitchLimitReached(
        limit.surface === 'terminal' ? limit : { ...limit, automaticSwitchingEnabled: true }
      )
    }
    return true
  }

  attempt(
    id: string,
    cut: HostUsageLimitCut,
    now: number,
    decision: AutomaticAccountSwitchReason | 'moved',
    hop = 0,
    skip?: Pick<AutomaticAccountSwitchSkip, 'reason'>,
    threw = false
  ): void {
    const limit = this.seen.get(`chat:${id}:${cut.turnItemId}`)
    if (limit) {
      this.decide(limit, cut, now, decision, hop, skip, threw)
      const shown = shownReasonOf(limit, now)
      if (shown !== limit.shown) {
        limit.shown = shown
        this.onShownReasonChange?.(id)
      }
    }
  }

  private decide(
    limit: Limit,
    cut: HostUsageLimitCut,
    now: number,
    decision: AutomaticAccountSwitchReason | 'moved',
    hop: number,
    skip: Pick<AutomaticAccountSwitchSkip, 'reason'> | undefined,
    threw: boolean
  ): void {
    const provider = toAutomaticSwitchTelemetryProvider(limit.provider)
    if (!provider || now >= (limit.resetAt ?? Infinity)) {
      return
    }
    const previous = limit.last
    if (!this.reportLimit(limit) || (decision === 'not_eligible' && previous)) {
      return
    }
    const reason =
      limit.external && !skip && decision !== 'moved' && !threw ? 'external_login' : decision
    const skipReason =
      skip && skip.reason !== 'stays-on-profile'
        ? skip.reason
        : reason === 'external_login' || reason === 'source_unknown' || reason === 'not_eligible'
          ? reason
          : undefined
    const outcome =
      reason === 'moved'
        ? 'moved'
        : skipReason
          ? 'skipped'
          : reason === 'person_or_newer_work' || reason === 'unnamed'
            ? 'superseded'
            : 'failed'
    if (
      previous === reason &&
      outcome === limit.outcome &&
      (reason !== 'moved' || hop === limit.movedHop)
    ) {
      return
    }
    limit.last = reason
    limit.outcome = outcome
    limit.movedHop = hop
    const common = {
      provider,
      surface: 'chat' as const,
      runtime: limit.runtime,
      hop: clampAutomaticSwitchHop(hop),
      onward: Boolean(cut.signedOut || hop),
      ...(previous && { previous })
    }
    trackAutomaticAccountSwitchAttempt({
      ...common,
      outcome,
      ...(reason !== 'moved' && { reason }),
      ...(skipReason && { skip_reason: skipReason }),
      ...(outcome === 'failed' && { failure_class: threw ? 'threw' : 'select_failed' })
    })
  }

  batch(
    result: AutomaticAccountSwitchResult | undefined,
    stopped: AutomaticSwitchStop | undefined,
    failed: boolean,
    now: () => number
  ) {
    const moved = result && !('reasons' in result) ? result : undefined
    const reasons = result && 'reasons' in result ? result.reasons : moved?.skippedReasons
    const deferred = result && 'reasons' in result ? result.deferred : undefined
    const waiting = deferred && new Set(deferred.map((c) => c.id))
    const skips = new Map(
      reasons?.map(({ cut, reason, hop, timedOut }) => [cut.id, { reason, hop, timedOut }])
    )
    return (c: AutomaticAccountSwitchCut, didMove: boolean, key: string) => {
      const skip = skips.get(c.id)
      if (didMove) {
        const hop = moved?.handledHops ? moved.handledHops.get(key) : moved?.hop
        this.attempt(c.id, c.cut, now(), 'moved', hop)
      } else if (skip && skip.reason !== 'stays-on-profile') {
        this.attempt(c.id, c.cut, now(), skip.timedOut ? 'timeout' : skip.reason, skip.hop, skip)
      } else if (typeof stopped === 'object') {
        const reason = stopped.external.has(c.id) ? 'external_login' : 'source_unknown'
        this.attempt(c.id, c.cut, now(), reason)
      } else if (stopped !== 'waiting' && !waiting?.has(c.id)) {
        this.attempt(
          c.id,
          c.cut,
          now(),
          failed ? 'switch_failed' : (stopped ?? 'unnamed'),
          0,
          undefined,
          failed
        )
      }
    }
  }

  clear(): void {
    this.seen.clear()
  }
}

export function trackAutomaticAccountSwitchingSettingChanged(
  enabled: boolean,
  source: AutomaticAccountSwitchingSettingSource
): void {
  try {
    track('automatic_account_switching_setting_changed', { enabled, source })
  } catch {
    // Telemetry never breaks settings persistence.
  }
}

export function noteChatUsageLimitReached(
  deduper: AutomaticSwitchLimitReachedDeduper,
  id: string,
  cut: HostUsageLimitCut,
  now: number,
  store: {
    hostId: string
    getRecord(id: string): AgentSessionRecord | null
  },
  switchingOn: () => boolean
): void {
  const record = store.getRecord(id)
  if (!record || record.location.executionHostId !== store.hostId) {
    return
  }
  if (cut.turnEndedAt === undefined) {
    return
  }
  const resetAt = effectiveCutCooldownResetAt({ ...cut, turnEndedAt: cut.turnEndedAt }, now)
  if (resetAt <= now) {
    return
  }
  deduper.emitOnce(`chat:${id}:${cut.turnItemId}`, {
    resetAt,
    external: usageLimitCutLaunch(record, cut.fence, cut.launchAccount).accountId?.startsWith(
      'auth:'
    ),
    provider: record.provider,
    surface: 'chat',
    runtime: record.location.executionHostId === LOCAL_EXECUTION_HOST_ID ? 'local' : 'remote',
    switchingOn
  })
}

export function trackAutomaticAccountSwitchingSettingUpdate(
  before: { automaticAccountSwitching?: boolean },
  after: { automaticAccountSwitching?: boolean },
  updates: { automaticAccountSwitching?: boolean | null; experimentalAccountSwitching?: boolean },
  source: AutomaticAccountSwitchingSettingSource = 'settings'
): void {
  const touched =
    updates.automaticAccountSwitching !== undefined ||
    updates.experimentalAccountSwitching === false
  if (
    touched &&
    (before.automaticAccountSwitching === true) !== (after.automaticAccountSwitching === true)
  ) {
    trackAutomaticAccountSwitchingSettingChanged(after.automaticAccountSwitching === true, source)
  }
}
