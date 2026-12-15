// Closed-enum, non-throwing telemetry helpers for usage-limit denominator and setting changes.
// Never include account emails, ids, display names, paths, session/thread ids, prompt or error text.

import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type {
  AutomaticAccountSwitchRuntime,
  AutomaticAccountSwitchSurface,
  AutomaticAccountSwitchingSettingSource
} from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { toAutomaticSwitchTelemetryProvider } from './automatic-account-switch-telemetry'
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

const DEFAULT_MAX_DEDUPED_LIMIT_KEYS = 512

/** Bounded FIFO deduper so each (run, limit event) emits at most once without unbounded growth. */
export class AutomaticSwitchLimitReachedDeduper {
  private readonly seen = new Set<string>()

  constructor(private readonly maxEntries = DEFAULT_MAX_DEDUPED_LIMIT_KEYS) {}

  emitOnce(
    key: string,
    args: {
      provider: string | undefined
      surface: AutomaticAccountSwitchSurface
      runtime: AutomaticAccountSwitchRuntime
      automaticSwitchingEnabled: boolean
    }
  ): void {
    if (this.seen.has(key)) {
      return
    }
    if (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.values().next().value
      if (oldest !== undefined) {
        this.seen.delete(oldest)
      }
    }
    this.seen.add(key)
    trackAutomaticAccountSwitchLimitReached(args)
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
