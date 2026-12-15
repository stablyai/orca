import { describe, expect, it } from 'vitest'
import { appRailWidthBucket } from './app-rail-telemetry'
import { appRailAutoHideToggledSchema } from '../../../../shared/telemetry/schemas/telemetry-app-rail-event-schemas'

describe('app rail telemetry', () => {
  it('buckets widths at the breakpoint edges', () => {
    expect(appRailWidthBucket(1279)).toBe('lt_1280')
    expect(appRailWidthBucket(1280)).toBe('1280_1439')
    expect(appRailWidthBucket(1440)).toBe('1440_1679')
    expect(appRailWidthBucket(1680)).toBe('1680_1919')
    expect(appRailWidthBucket(1920)).toBe('1920_2559')
    expect(appRailWidthBucket(2560)).toBe('gte_2560')
  })

  it('accepts the emitted payload and rejects raw pixels', () => {
    const payload = {
      auto_hide: true,
      source: 'hide_handle',
      window_width_bucket: '1440_1679',
      screen_width_bucket: '1680_1919',
      sample_rate: 0.2
    }
    expect(appRailAutoHideToggledSchema.safeParse(payload).success).toBe(true)
    expect(appRailAutoHideToggledSchema.safeParse({ ...payload, window_width: 1512 }).success).toBe(
      false
    )
  })
})
