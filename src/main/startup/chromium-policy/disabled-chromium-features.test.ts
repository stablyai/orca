import { describe, expect, it } from 'vitest'
import {
  disabledChromiumFeatures,
  mergeDisabledChromiumFeatures
} from './disabled-chromium-features'

describe('disabledChromiumFeatures', () => {
  it('opts out of Chromium background EcoQoS only on Windows', () => {
    expect(disabledChromiumFeatures(false, 'win32')).toContain('UseEcoQoSForBackgroundProcess')
    expect(disabledChromiumFeatures(true, 'win32')).toContain('UseEcoQoSForBackgroundProcess')
    expect(disabledChromiumFeatures(false, 'darwin')).not.toContain('UseEcoQoSForBackgroundProcess')
    expect(disabledChromiumFeatures(false, 'linux')).not.toContain('UseEcoQoSForBackgroundProcess')
  })
})

describe('mergeDisabledChromiumFeatures', () => {
  it('keeps existing --disable-features entries and removes duplicates', () => {
    expect(
      mergeDisabledChromiumFeatures(' SomeOtherFeature, FedCm ,, SomeOtherFeature ', [
        'IntensiveWakeUpThrottling',
        'FedCm'
      ])
    ).toEqual(['IntensiveWakeUpThrottling', 'FedCm', 'SomeOtherFeature'])
  })

  it('uses the defaults when no switch value exists', () => {
    expect(mergeDisabledChromiumFeatures('', ['FedCm'])).toEqual(['FedCm'])
  })
})
