import { describe, expect, it } from 'vitest'
import {
  gpuPreferenceChromiumSwitch,
  parseGpuPreferenceMarker,
  serializeGpuPreferenceMarker
} from './gpu-preference-marker'

describe('gpu preference marker', () => {
  it('round-trips each preference for its own profile only', () => {
    for (const preference of ['auto', 'low-power', 'high-performance'] as const) {
      const text = serializeGpuPreferenceMarker(preference, 'local-default')
      expect(parseGpuPreferenceMarker(text, 'local-default')).toBe(preference)
      expect(parseGpuPreferenceMarker(text, 'other-profile')).toBeNull()
    }
  })

  it('rejects malformed or unknown markers', () => {
    expect(parseGpuPreferenceMarker('', 'p')).toBeNull()
    expect(parseGpuPreferenceMarker('{', 'p')).toBeNull()
    expect(
      parseGpuPreferenceMarker('{"schemeVersion":1,"preference":"turbo","profileId":"p"}', 'p')
    ).toBeNull()
    expect(
      parseGpuPreferenceMarker('{"schemeVersion":2,"preference":"low-power","profileId":"p"}', 'p')
    ).toBeNull()
    expect(parseGpuPreferenceMarker('{"schemeVersion":1,"preference":"low-power"}', 'p')).toBeNull()
  })
})

describe('gpuPreferenceChromiumSwitch', () => {
  it('forces the chosen GPU on Windows and macOS only', () => {
    for (const platform of ['win32', 'darwin'] as const) {
      expect(gpuPreferenceChromiumSwitch('low-power', platform)).toBe('force_low_power_gpu')
      expect(gpuPreferenceChromiumSwitch('high-performance', platform)).toBe(
        'force_high_performance_gpu'
      )
      expect(gpuPreferenceChromiumSwitch('auto', platform)).toBeNull()
    }
    expect(gpuPreferenceChromiumSwitch('high-performance', 'linux')).toBeNull()
  })
})
