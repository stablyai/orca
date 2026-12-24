import { randomUUID } from 'node:crypto'
import type { PostHog } from 'posthog-node'
import type { CommonProps } from '../../shared/telemetry/telemetry-event-classification'
import type { OptInVia } from '../../shared/telemetry/schemas/telemetry-property-schemas'
import type { Store } from '../persistence/loading-store/store'
import { consumeBurstToken } from './burst-cap'
import { isConsentEnvOverridden, resolveConsent, telemetryWithOptIn } from './consent'
import { TELEMETRY_OPT_OUT_PERSIST_FAILED, persistOptOut } from './mobile-outcome-rollup'
import { waitForCaptureEnqueue } from './posthog-transport'
import { validate } from './validator'

/** Enqueue opt-out directly before disabling the SDK; track would reject it under the newly stored preference. */
async function captureOptOutBeforeSdkOptOut(
  client: PostHog,
  common: CommonProps,
  via: OptInVia
): Promise<void> {
  if (!consumeBurstToken('telemetry_opted_out')) {
    return
  }
  const validated = validate('telemetry_opted_out', { via })
  if (!validated.ok) {
    return
  }
  const uuid = randomUUID()
  const enqueued = waitForCaptureEnqueue(client, 'telemetry_opted_out', uuid)
  client.capture({
    distinctId: common.install_id,
    event: 'telemetry_opted_out',
    uuid,
    properties: { ...common, ...validated.props, $process_person_profile: false }
  })
  if (!(await enqueued)) {
    console.warn('[telemetry] telemetry_opted_out did not enqueue before SDK opt-out')
  }
}

/** Always opts the SDK out, even when the capture fails or is skipped for lack of common props. */
export async function captureOptOutThenOptOutSdk(
  client: PostHog,
  common: CommonProps | null,
  via: OptInVia,
  shouldOptOutSdk: () => boolean = () => true
): Promise<void> {
  try {
    if (common) {
      await captureOptOutBeforeSdkOptOut(client, common, via)
    }
  } catch (err) {
    console.warn('[telemetry] telemetry_opted_out capture failed before SDK opt-out:', err)
  } finally {
    if (shouldOptOutSdk()) {
      await client.optOut()
    }
  }
}

let consentGeneration = 0
let optOutPersistFailed = false
let inFlightOptOut: Promise<void> | null = null

export const hasUnpersistedOptOut = (): boolean => optOutPersistFailed || inFlightOptOut !== null
export const resetConsentTransitions = (): number => (
  (optOutPersistFailed = false),
  (inFlightOptOut = null),
  ++consentGeneration
)

type ConsentHooks = {
  setPending: (pending: boolean) => void
  startClient: () => Promise<PostHog | null>
  getClient: () => PostHog | null
  getCommon: () => CommonProps | null
}

/** Sequences overlapping consent changes so stale awaits never invert SDK state or hide failed opt-out writes. */
export function runConsentTransition(
  store: Store,
  via: OptInVia | null,
  optedIn: boolean,
  hooks: ConsentHooks,
  onOptedIn: () => void
): Promise<void> {
  if (via === null && hasUnpersistedOptOut()) {
    return Promise.resolve()
  }
  if (!optedIn && inFlightOptOut) {
    return inFlightOptOut
  }
  const priorPersistFailed = optOutPersistFailed
  const generation = resetConsentTransitions()
  const run = (async (): Promise<void> => {
    const prev = store.getSettings().telemetry
    const alreadyOptedOut = !optedIn && (prev?.optedIn === false || priorPersistFailed)
    hooks.setPending(!optedIn)
    let persistFailed = false
    try {
      if (via !== null) {
        await hooks.startClient()
        if (generation !== consentGeneration) {
          return
        }
      }
      const next = telemetryWithOptIn(store.getSettings(), optedIn)
      store.updateSettings({ telemetry: next }, { notifyListeners: optedIn })
      try {
        await persistOptOut(store, optedIn)
      } catch {
        persistFailed = true
        if (generation === consentGeneration && !optedIn) {
          optOutPersistFailed = true
          if (prev) {
            const telemetry = { ...prev, mobileOutcomes: next.mobileOutcomes }
            store.updateSettings({ telemetry }, { notifyListeners: false })
          }
        }
      }
      if (!optedIn && generation === consentGeneration && (!persistFailed || prev)) {
        try {
          store.notifySettingsChanged?.({ telemetry: store.getSettings().telemetry ?? next })
        } catch {
          console.warn('[telemetry] failed to notify telemetry opt-out')
        }
      }
    } finally {
      if (generation === consentGeneration && !optedIn && !persistFailed) {
        hooks.setPending(false)
      }
    }
    const ownsSdk = () => generation === consentGeneration && !isConsentEnvOverridden()
    const client = ownsSdk() ? hooks.getClient() : null
    if (client) {
      await (optedIn
        ? client.optIn()
        : alreadyOptedOut && client.optedOut
          ? client.optOut()
          : captureOptOutThenOptOutSdk(client, hooks.getCommon(), via ?? 'settings', ownsSdk))
    }
    if (generation !== consentGeneration) {
      const live = isConsentEnvOverridden() ? null : hooks.getClient()
      const enabled = resolveConsent(store.getSettings()).effective === 'enabled'
      if (live && enabled !== !live.optedOut) {
        await (enabled ? live.optIn() : live.optOut())
      }
      return
    }
    if (optedIn) {
      onOptedIn()
    } else if (persistFailed) {
      throw new Error(TELEMETRY_OPT_OUT_PERSIST_FAILED)
    }
  })()
  if (optedIn) {
    return run
  }
  const tracked = run.finally(() => void (inFlightOptOut === tracked && (inFlightOptOut = null)))
  return (inFlightOptOut = tracked)
}
