import { afterEach, expect, it, vi } from 'vitest'
import { readMobilePushPolicy } from './mobile-push-delivery-policy'

afterEach(() => vi.unstubAllEnvs())

it('uses the saved privacy choice unless the sending host overrides it', () => {
  vi.stubEnv('ORCA_MOBILE_PUSH_MODE', '')
  expect(readMobilePushPolicy(undefined)).toEqual({ mode: 'full', overridden: false })
  expect(readMobilePushPolicy('redacted')).toEqual({ mode: 'redacted', overridden: false })
  vi.stubEnv('ORCA_MOBILE_PUSH_MODE', ' REDACTED ')
  expect(readMobilePushPolicy('full')).toEqual({ mode: 'redacted', overridden: true })
  vi.stubEnv('ORCA_MOBILE_PUSH_MODE', 'unknown')
  expect(readMobilePushPolicy('full')).toEqual({ mode: 'disabled', overridden: true })
})
