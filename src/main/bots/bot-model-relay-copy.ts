import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { RelayFailureReason } from '#shared/bots/bot-model-relay'

export function modelRelayTranslate(
  key: string,
  english: string,
  values: Record<string, string | number> = {}
): string {
  const translate = getRuntimeDesktopSurface().translateNotification
  return translate
    ? translate(`bots.modelRelayCopy.${key}`, english, values)
    : englishTranslate(key, english, values)
}

export function modelRelayReasonText(reason: RelayFailureReason): string {
  switch (reason) {
    case 'usage_limit':
      return modelRelayTranslate('reasonUsageLimit', 'usage limit reached')
    case 'rate_limited':
      return modelRelayTranslate('reasonRateLimited', 'rate limited')
    case 'auth':
      return modelRelayTranslate('reasonAuth', 'sign-in or auth failed')
    case 'provider_exit':
      return modelRelayTranslate('reasonProviderExit', 'engine exited or crashed')
    case 'provider_unavailable':
      return modelRelayTranslate('reasonProviderUnavailable', 'engine or service unavailable')
    case 'switch_failed':
      return modelRelayTranslate('reasonSwitchFailed', 'could not switch')
  }
}

export function modelRelayFailureSummary(
  failures: readonly { slot: number; reason: RelayFailureReason }[]
): string {
  return failures
    .map((failure) =>
      modelRelayTranslate('failureEntry', 'Model {{slot}}: {{reason}}', {
        slot: failure.slot,
        reason: modelRelayReasonText(failure.reason)
      })
    )
    .join('; ')
}
