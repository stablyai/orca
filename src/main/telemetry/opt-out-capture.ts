import { randomUUID } from 'node:crypto'
import type { PostHog } from 'posthog-node'
import type { CommonProps } from '../../shared/telemetry/telemetry-event-classification'
import type { OptInVia } from '../../shared/telemetry/schemas/telemetry-property-schemas'
import type { Store } from '../persistence/loading-store/store'
import { consumeBurstToken } from './burst-cap'
import { isConsentEnvOverridden, resolveConsent, telemetryWithOptIn } from './consent'
import { persistOptOut } from './mobile-outcome-rollup'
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
  via: OptInVia
): Promise<void> {
  try {
    if (common) {
      await captureOptOutBeforeSdkOptOut(client, common, via)
    }
  } catch (err) {
    console.warn('[telemetry] telemetry_opted_out capture failed before SDK opt-out:', err)
  } finally {
    await client.optOut()
  }
}

let consentGeneration = 0
let optOutPersistFailed = false

export const hasUnpersistedOptOut = (): boolean => optOutPersistFailed
export const resetConsentTransitions = (): number => (
  (optOutPersistFailed = false),
  ++consentGeneration
)

type ConsentHooks = {
  setPending: (pending: boolean) => void
  startClient: () => Promise<PostHog | null>
  getClient: () => PostHog | null
  getCommon: () => CommonProps | null
}

/** Sequences overlapping consent changes so stale awaits never invert SDK state or hide failed opt-out writes. */
export async function runConsentTransition(
  store: Store,
  via: OptInVia | null,
  optedIn: boolean,
  hooks: ConsentHooks,
  onOptedIn: () => void
): Promise<void> {
  const generation = resetConsentTransitions()
  const alreadyOptedOut = !optedIn && store.getSettings().telemetry?.optedIn === false
  hooks.setPending(!optedIn)
  let persistError: unknown = null
  try {
    if (via !== null) {
      await hooks.startClient()
      if (generation !== consentGeneration) {
        return
      }
    }
    store.updateSettings(
      { telemetry: telemetryWithOptIn(store.getSettings(), optedIn) },
      { notifyListeners: true }
    )
    try {
      await persistOptOut(store, optedIn)
    } catch (err) {
      persistError = err
    }
  } finally {
    if (generation === consentGeneration && !optedIn) {
      hooks.setPending(false)
    }
  }
  const liveClient = () => (isConsentEnvOverridden() ? null : hooks.getClient())
  if (generation === consentGeneration) {
    const client = liveClient()
    if (client) {
      await (optedIn
        ? client.optIn()
        : alreadyOptedOut && client.optedOut
          ? client.optOut()
          : captureOptOutThenOptOutSdk(client, hooks.getCommon(), via ?? 'settings'))
    }
  }
  if (generation !== consentGeneration) {
    const live = liveClient()
    const enabled = resolveConsent(store.getSettings()).effective === 'enabled'
    if (live && enabled !== !live.optedOut) {
      await (enabled ? live.optIn() : live.optOut())
    }
    return
  }
  if (optedIn) {
    onOptedIn()
  } else if (persistError !== null) {
    optOutPersistFailed = true
    throw persistError
  }
}
