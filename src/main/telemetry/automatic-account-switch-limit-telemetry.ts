// Closed-enum, non-throwing telemetry helpers for usage-limit denominator, dedupe, and setting changes.
// Never include account emails, ids, display names, paths, session/thread ids, prompt or error text.

import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type * as schema from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { AutomaticAccountSwitchSkip } from '../providers/accounts/automatic-switch-adapter'
import type { AutomaticAccountSwitchSkipReason } from '../providers/accounts/automatic-switch-reason'
import { toAutomaticSwitchTelemetryProvider } from './automatic-account-switch-telemetry'
import { track } from './client'

const skipTelemetryReasons = new WeakMap<
  AutomaticAccountSwitchSkip,
  schema.AutomaticAccountSwitchReason
>()

export const withSkipTelemetryReason = (
  skip: AutomaticAccountSwitchSkip,
  reason: schema.AutomaticAccountSwitchReason
): AutomaticAccountSwitchSkip => {
  skipTelemetryReasons.set(skip, reason)
  return skip
}

export const readSkipTelemetryReason = (
  skip: AutomaticAccountSwitchSkip
): schema.AutomaticAccountSwitchReason | undefined => skipTelemetryReasons.get(skip)

const SKIP_REASONS = new Set<schema.AutomaticAccountSwitchReason>([
  'no-other-account',
  'all-cooling-down',
  'all-paused',
  'not-signed-in',
  'history-cannot-move',
  'external_login',
  'source_unknown',
  'not_eligible'
])

export function nonMoveAttemptProps(
  provider: schema.AutomaticAccountSwitchTelemetryProvider,
  surface: schema.AutomaticAccountSwitchSurface,
  reason: schema.AutomaticAccountSwitchReason,
  onward: boolean,
  hop: number,
  runtime: schema.AutomaticAccountSwitchRuntime,
  legacySkip?: AutomaticAccountSwitchSkipReason,
  failureClass?: schema.AutomaticAccountSwitchFailureClass
): Omit<schema.AutomaticAccountSwitchAttemptProps, 'previous'> {
  const base = { provider, surface, reason, onward, hop, runtime }
  if (legacySkip && legacySkip !== 'stays-on-profile' && reason === legacySkip) {
    return { ...base, outcome: 'skipped', skip_reason: legacySkip }
  }
  if (SKIP_REASONS.has(reason)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SKIP_REASONS contains only skip_reason enum members.
    const skip_reason = reason as NonNullable<
      schema.AutomaticAccountSwitchAttemptProps['skip_reason']
    >
    return { ...base, outcome: 'skipped', skip_reason }
  }
  if (reason === 'person_or_newer_work') {
    return { ...base, outcome: 'superseded' }
  }
  return { ...base, outcome: 'failed', failure_class: failureClass ?? 'select_failed' }
}

export function trackAutomaticAccountSwitchLimitReached(args: {
  provider: string | undefined
  surface: schema.AutomaticAccountSwitchSurface
  runtime: schema.AutomaticAccountSwitchRuntime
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

const DEFAULT_MAX_DEDUPED_LIMIT_KEYS = 512
type LimitReachedEntry =
  | { state: 'off' }
  | { state: 'unseen' }
  | { state: 'sent'; sig: string; last: schema.AutomaticAccountSwitchPrevious }

/** Bounded FIFO deduper: emits limit_reached once (enabled only) and attempts only on change. */
export class AutomaticSwitchLimitReachedDeduper {
  private readonly seen = new Map<string, LimitReachedEntry>()
  constructor(private readonly maxEntries = DEFAULT_MAX_DEDUPED_LIMIT_KEYS) {}

  emitOnce(
    key: string,
    args: {
      provider: string | undefined
      surface: schema.AutomaticAccountSwitchSurface
      runtime: schema.AutomaticAccountSwitchRuntime
      automaticSwitchingEnabled: boolean
    }
  ): void {
    if (this.seen.has(key)) {
      return
    }
    if (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.keys().next().value
      if (oldest !== undefined) {
        this.seen.delete(oldest)
      }
    }
    this.seen.set(key, { state: args.automaticSwitchingEnabled ? 'unseen' : 'off' })
    if (args.automaticSwitchingEnabled) {
      trackAutomaticAccountSwitchLimitReached(args)
    }
  }

  isUnseen(key: string): boolean {
    return this.seen.get(key)?.state === 'unseen'
  }

  recordAttempt(
    key: string,
    props: Omit<schema.AutomaticAccountSwitchAttemptProps, 'previous'>
  ): void {
    const entry = this.seen.get(key)
    if (!entry) {
      return
    }
    const sig =
      props.outcome === 'moved' ? `moved:${props.hop}` : `${props.outcome}:${props.reason}`
    const last: schema.AutomaticAccountSwitchPrevious =
      props.outcome === 'moved' ? 'moved' : props.reason!
    if (entry.state === 'sent' && entry.sig === sig) {
      return
    }
    if (entry.state === 'off') {
      trackAutomaticAccountSwitchLimitReached({
        provider: props.provider,
        surface: props.surface,
        runtime: props.runtime,
        automaticSwitchingEnabled: true
      })
    }
    const previous = entry.state === 'sent' ? entry.last : undefined
    this.seen.set(key, { state: 'sent', sig, last })
    try {
      track('automatic_account_switch_attempt', { ...props, ...(previous ? { previous } : {}) })
    } catch {
      // Telemetry never breaks the switching path.
    }
  }

  clear(): void {
    this.seen.clear()
  }
}

export function trackAutomaticAccountSwitchingSettingChanged(
  enabled: boolean,
  source: schema.AutomaticAccountSwitchingSettingSource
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
  turnItemId: string,
  store: {
    hostId: string
    getRecord(id: string): { provider: string; location: { executionHostId: string } } | null
  },
  automaticSwitchingEnabled: boolean
): void {
  const record = store.getRecord(id)
  if (!record || record.location.executionHostId !== store.hostId) {
    return
  }
  deduper.emitOnce(`chat:${id}:${turnItemId}`, {
    provider: record.provider,
    surface: 'chat',
    runtime: record.location.executionHostId === LOCAL_EXECUTION_HOST_ID ? 'local' : 'remote',
    automaticSwitchingEnabled
  })
}

export function trackAutomaticAccountSwitchingSettingUpdate(
  before: { automaticAccountSwitching?: boolean },
  after: { automaticAccountSwitching?: boolean },
  updates: { automaticAccountSwitching?: boolean | null; experimentalAccountSwitching?: boolean },
  source: schema.AutomaticAccountSwitchingSettingSource = 'settings'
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
