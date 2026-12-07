import { describe, expect, it } from 'vitest'
import {
  parseWindowsGpuPreferenceState,
  planWindowsGpuPreference,
  serializeWindowsGpuPreferenceState,
  windowsGpuPreferenceRegistryData
} from './windows-gpu-preference-plan'

const POWER = 'GpuPreference=1;'
const PERF = 'GpuPreference=2;'

describe('windowsGpuPreferenceRegistryData', () => {
  it('uses the Windows graphics settings format', () => {
    expect(windowsGpuPreferenceRegistryData('low-power')).toBe(POWER)
    expect(windowsGpuPreferenceRegistryData('high-performance')).toBe(PERF)
    expect(windowsGpuPreferenceRegistryData('auto')).toBeNull()
  })
})

describe('planWindowsGpuPreference', () => {
  it('restores the user value that predates every Orca overwrite', () => {
    const user = 'GpuPreference=0;'
    const first = planWindowsGpuPreference('low-power', user, null)
    expect(first).toEqual({
      action: { kind: 'set', data: POWER },
      ownership: { previous: user, written: POWER }
    })
    const second = planWindowsGpuPreference('high-performance', POWER, first.ownership)
    expect(second).toEqual({
      action: { kind: 'set', data: PERF },
      ownership: { previous: user, written: PERF }
    })
    expect(planWindowsGpuPreference('auto', PERF, second.ownership)).toEqual({
      action: { kind: 'set', data: user },
      ownership: null
    })
  })

  it('deletes the value on auto when it was absent before Orca wrote it', () => {
    const owned = planWindowsGpuPreference('high-performance', null, null).ownership
    expect(owned).toEqual({ previous: null, written: PERF })
    expect(planWindowsGpuPreference('auto', PERF, owned)).toEqual({
      action: { kind: 'delete' },
      ownership: null
    })
  })

  it('leaves values Orca never wrote, or the user changed since, untouched on auto', () => {
    expect(planWindowsGpuPreference('auto', PERF, null)).toEqual({
      action: { kind: 'none' },
      ownership: null
    })
    expect(planWindowsGpuPreference('auto', POWER, { previous: null, written: PERF })).toEqual({
      action: { kind: 'none' },
      ownership: null
    })
  })

  it('does not claim a matching value it did not write', () => {
    expect(planWindowsGpuPreference('high-performance', PERF, null)).toEqual({
      action: { kind: 'none' },
      ownership: null
    })
  })
})

describe('windows gpu preference state', () => {
  it('round-trips ownership and drops malformed entries', () => {
    const entries = {
      'C:\\Orca\\Orca.exe': { previous: null, written: PERF },
      'C:\\Old\\Orca.exe': { previous: 'GpuPreference=0;', written: POWER }
    }
    expect(parseWindowsGpuPreferenceState(serializeWindowsGpuPreferenceState(entries))).toEqual(
      entries
    )
    expect(
      parseWindowsGpuPreferenceState(
        '{"schemeVersion":1,"entries":{"a":{"previous":1,"written":"x"},"b":{"previous":null,"written":"y"}}}'
      )
    ).toEqual({ b: { previous: null, written: 'y' } })
    expect(parseWindowsGpuPreferenceState('not json')).toEqual({})
    expect(parseWindowsGpuPreferenceState('{"schemeVersion":9,"entries":{}}')).toEqual({})
  })
})
