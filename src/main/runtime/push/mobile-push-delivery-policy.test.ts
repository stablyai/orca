import { describe, expect, it, vi } from 'vitest'
import {
  normalizeNotificationSettings,
  persistedNotificationSettingsRepaired
} from '../../persistence/applying-settings/onboarding-normalization'
import {
  readMobilePushDeliveryModeOverride,
  resolveMobilePushDeliveryMode
} from './mobile-push-delivery-policy'

describe('mobile push delivery mode', () => {
  it('lets ORCA_MOBILE_PUSH_MODE override the saved setting and fails closed on bad input', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const resolve = (env: string | undefined, saved: unknown): string =>
      resolveMobilePushDeliveryMode(
        readMobilePushDeliveryModeOverride({ ORCA_MOBILE_PUSH_MODE: env }),
        saved
      )

    expect(resolve(undefined, 'redacted')).toBe('redacted')
    expect(resolve('  ', 'disabled')).toBe('disabled')
    expect(resolve(undefined, undefined)).toBe('full')
    expect(resolve(undefined, 'summary')).toBe('disabled')
    expect(resolve('full', 'redacted')).toBe('full')
    expect(resolve(' Redacted ', 'full')).toBe('redacted')
    expect(resolve('nope', 'full')).toBe('disabled')
  })

  it('reads an unrecognized saved mode as Off without rewriting the profile', () => {
    const raw = { ...normalizeNotificationSettings(undefined), mobilePushMode: 'summary' }
    const normalized = normalizeNotificationSettings(raw)

    expect(normalized.mobilePushMode).toBe('disabled')
    expect(persistedNotificationSettingsRepaired(raw, normalized)).toBe(false)
    expect(normalizeNotificationSettings({}).mobilePushMode).toBe('full')
  })
})
