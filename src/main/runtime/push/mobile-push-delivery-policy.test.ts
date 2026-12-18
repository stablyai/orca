import { describe, expect, it, vi } from 'vitest'
import {
  mobilePushPayloadStillAllowed,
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
    expect(resolve(undefined, 'bogus')).toBe('full')
    expect(resolve('full', 'redacted')).toBe('full')
    expect(resolve(' Redacted ', 'full')).toBe('redacted')
    expect(resolve('nope', 'full')).toBe('disabled')
  })

  it('never lets a payload out after the mode became more private', () => {
    expect(mobilePushPayloadStillAllowed('full', 'full')).toBe(true)
    expect(mobilePushPayloadStillAllowed('redacted', 'full')).toBe(true)
    expect(mobilePushPayloadStillAllowed('redacted', 'redacted')).toBe(true)
    expect(mobilePushPayloadStillAllowed('full', 'redacted')).toBe(false)
    expect(mobilePushPayloadStillAllowed('full', 'disabled')).toBe(false)
    expect(mobilePushPayloadStillAllowed('redacted', 'disabled')).toBe(false)
  })
})
