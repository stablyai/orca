// Closed-enum, non-throwing telemetry helpers for usage-limit denominator and setting changes.
// Never include account emails, ids, display names, paths, session/thread ids, prompt or error text.

import { effectiveCutCooldownResetAt } from '../../shared/agent-accounts/account-cooldown-codec'
import type { UsageLimitSweepDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import {
  noSubscriptionRefusal,
  type HostUsageLimitCut
} from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
  AutomaticSwitchStop
} from '../providers/accounts/automatic-switch-adapter'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type {
  AutomaticAccountSwitchAttemptProps,
  AutomaticAccountSwitchCooldownRoom,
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
  repeatAccount?: () => boolean | undefined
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
      ...(args.repeatAccount?.() && { repeat_account: true as const }),
      automatic_switching_enabled: args.automaticSwitchingEnabled
    })
  } catch {
    // Telemetry never breaks limit detection or switching.
  }
}

type Limit = {
  repeatAccount?: () => boolean | undefined
  provider: string | undefined
  runtime: AutomaticAccountSwitchRuntime
  reported?: boolean
  terminalResult?: string
  resetAt?: number
  external?: boolean
  last?: AutomaticAccountSwitchAttemptProps['previous']
  outcome?: AutomaticAccountSwitchAttemptProps['outcome']
  movedHop?: number
} & (
  | { surface: 'chat'; switchingOn: (provider?: string) => boolean }
  | { surface: 'terminal'; automaticSwitchingEnabled: boolean }
)
const DEFAULT_MAX_DEDUPED_LIMIT_KEYS = 512

/** Bounded FIFO deduper so each (run, limit event) emits at most once without unbounded growth. */
export class AutomaticSwitchLimitReachedDeduper {
  private readonly seen = new Map<string, Limit>()

  constructor(private readonly maxEntries = DEFAULT_MAX_DEDUPED_LIMIT_KEYS) {}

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

  terminalAttempt(key: string, props: AutomaticAccountSwitchAttemptProps): void {
    const limit = this.seen.get(key)
    if (limit?.provider === 'claude') {
      const result = JSON.stringify(props)
      if (limit.terminalResult === result) {
        return
      }
      limit.terminalResult = result
    }
    trackAutomaticAccountSwitchAttempt(props)
  }

  private reportLimit(limit: Limit): boolean {
    if (limit.surface === 'chat' && !limit.switchingOn(limit.provider)) {
      return false
    }
    if (!limit.reported) {
      limit.reported = true
      trackAutomaticAccountSwitchLimitReached(
        limit.surface === 'terminal' ? limit : { ...limit, automaticSwitchingEnabled: true }
      )
      limit.repeatAccount = undefined
    }
    return true
  }

  attempt(
    id: string,
    cut: HostUsageLimitCut,
    now: number,
    decision: AutomaticAccountSwitchReason | 'moved',
    hop = 0,
    skip?: Pick<AutomaticAccountSwitchSkip, 'reason'> & {
      room?: AutomaticAccountSwitchCooldownRoom
    },
    threw = false,
    reread?: AutomaticAccountSwitchResult['reread'],
    spentHost = false
  ): void {
    const limit = this.seen.get(`chat:${id}:${cut.turnItemId}`)
    const provider = toAutomaticSwitchTelemetryProvider(limit?.provider)
    if (!limit || !provider || (!spentHost && now >= (limit.resetAt ?? Infinity))) {
      return
    }
    const previous = limit.last
    if (
      !this.reportLimit(limit) ||
      (decision === 'not_eligible' && previous) ||
      (decision === 'person_or_newer_work' && previous === 'moved')
    ) {
      return
    }
    const reason =
      limit.external && !skip && decision !== 'moved' && !threw ? 'external_login' : decision
    const skipReason =
      skip && skip.reason !== 'stays-on-profile'
        ? skip.reason
        : reason === 'external_login' ||
            reason === 'source_unknown' ||
            reason === 'not_eligible' ||
            reason === 'chain_limit' ||
            reason === 'child_work_active'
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
    const refusal = noSubscriptionRefusal(cut.signedOut?.noSubscription)
    const common = {
      provider,
      surface: 'chat' as const,
      runtime: limit.runtime,
      hop: clampAutomaticSwitchHop(hop),
      onward: Boolean(cut.signedOut || hop),
      ...(cut.signedOut && { onward_cause: cut.signedOut.cause ?? ('signed-out' as const) }),
      ...(refusal && { refusal }),
      ...(previous && { previous })
    }
    trackAutomaticAccountSwitchAttempt({
      ...common,
      ...(reread && { reread }),
      outcome,
      ...(reason !== 'moved' && { reason }),
      ...(skipReason && { skip_reason: skipReason }),
      ...(skipReason === 'all-cooling-down' && skip?.room && { cooldown_room: skip.room }),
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
    const room = result && 'reasons' in result ? result.cooldownRoom : undefined
    const deferred = result && 'reasons' in result ? result.deferred : undefined
    const waiting = deferred && new Set(deferred.map((c) => c.id))
    const skips = new Map(
      reasons?.map(({ cut, reason, hop, timedOut }) => [cut.id, { reason, hop, timedOut, room }])
    )
    return (c: AutomaticAccountSwitchCut, didMove: boolean, key: string) => {
      const skip = skips.get(c.id)
      if (didMove) {
        const hop = moved?.handledHops ? moved.handledHops.get(key) : moved?.hop
        this.attempt(
          c.id,
          c.cut,
          now(),
          'moved',
          hop,
          undefined,
          false,
          result?.reread,
          !!c.spentHost
        )
      } else if (skip && skip.reason !== 'stays-on-profile') {
        const reason = skip.timedOut ? 'timeout' : skip.reason
        this.attempt(c.id, c.cut, now(), reason, skip.hop, skip, false, result?.reread)
      } else if (failed || stopped === 'switch_failed') {
        this.attempt(c.id, c.cut, now(), 'switch_failed', 0, undefined, failed)
      } else if (c.childWorkActive) {
        this.attempt(c.id, c.cut, now(), 'child_work_active')
      } else if (typeof stopped === 'object') {
        const reason = stopped.external.has(c.id) ? 'external_login' : 'source_unknown'
        this.attempt(c.id, c.cut, now(), reason)
      } else if (stopped !== 'waiting' && !waiting?.has(c.id)) {
        this.attempt(c.id, c.cut, now(), stopped ?? 'unnamed')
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
  deps: UsageLimitSweepDeps,
  startedAt: number
): void {
  if (
    cut.signedOut ||
    cut.switchOnly ||
    cut.turnEndedAt === undefined ||
    cut.turnEndedAt < startedAt
  ) {
    return
  }
  const { store, usageLimitAutoContinue: auto } = deps.host
  const now = deps.now()
  const record = store.getRecord(id)
  if (!record || record.location.executionHostId !== store.hostId) {
    return
  }
  const resetAt = effectiveCutCooldownResetAt({ ...cut, turnEndedAt: cut.turnEndedAt }, now)
  if (resetAt <= now) {
    return
  }
  const hit = usageLimitCutLaunch(record, cut.fence, cut.launchAccount)
  const payer = hit.route === 'system' ? null : hit.accountId
  deduper.emitOnce(`chat:${id}:${cut.turnItemId}`, {
    resetAt,
    external: hit.accountId?.startsWith('auth:'),
    repeatAccount: () =>
      !!cut.refused &&
      payer !== undefined &&
      cut.refused[0]?.id !== payer &&
      auto?.automaticSwitchAdapters?.get(record.provider)?.standing?.(cut.refused, now).has(payer),
    provider: record.provider,
    surface: 'chat',
    runtime: record.location.executionHostId === LOCAL_EXECUTION_HOST_ID ? 'local' : 'remote',
    switchingOn: (provider) => auto?.isAutomaticAccountSwitchingOn?.(provider) === true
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
