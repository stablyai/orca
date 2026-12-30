import { describe, expect, it } from 'vitest'
import {
  parseWindowsGpuPreferenceState,
  planWindowsGpuPreference,
  readGpuPreferenceFlag,
  serializeWindowsGpuPreferenceState,
  windowsGpuPreferenceStateKey,
  withGpuPreferenceFlag
} from './windows-gpu-preference-plan'

const POWER = 'GpuPreference=1;'
const PERF = 'GpuPreference=2;'
const SWAP = 'SwapEffectUpgradeEnable=1;'

describe('withGpuPreferenceFlag', () => {
  it('changes only GpuPreference and keeps the other flags', () => {
    expect(withGpuPreferenceFlag(null, '2')).toBe(PERF)
    expect(withGpuPreferenceFlag(SWAP, '2')).toBe(`${SWAP}${PERF}`)
    expect(withGpuPreferenceFlag(`GpuPreference=0;${SWAP}`, '1')).toBe(`${POWER}${SWAP}`)
    expect(withGpuPreferenceFlag(`${SWAP}${PERF}`, null)).toBe(SWAP)
    expect(withGpuPreferenceFlag(PERF, null)).toBeNull()
  })

  it('reads whitespace and case variants, and treats empty or bare flags as no preference', () => {
    expect(readGpuPreferenceFlag(' gpupreference = 2 ;')).toBe('2')
    expect(withGpuPreferenceFlag(`gpupreference = 2;${SWAP}`, '1')).toBe(`${POWER}${SWAP}`)
    expect(readGpuPreferenceFlag('GpuPreference=;')).toBeNull()
    expect(readGpuPreferenceFlag('GpuPreference;')).toBeNull()
    expect(withGpuPreferenceFlag(`${SWAP}GpuPreference;`, '2')).toBe(`${SWAP}${PERF}`)
  })

  it('honours the last of duplicate flags and writes one flag where the first one was', () => {
    const duplicated = `${SWAP}${POWER}DisableFlip=1;${PERF}`
    expect(readGpuPreferenceFlag(duplicated)).toBe('2')
    expect(withGpuPreferenceFlag(duplicated, '1')).toBe(`${SWAP}${POWER}DisableFlip=1;`)
    expect(withGpuPreferenceFlag(duplicated, null)).toBe(`${SWAP}DisableFlip=1;`)
  })
})

describe('planWindowsGpuPreference', () => {
  it('restores the GpuPreference that predates every Orca overwrite, keeping other flags', () => {
    const user = `${SWAP}GpuPreference=0;`
    const first = planWindowsGpuPreference('low-power', user, null)
    expect(first).toEqual({
      action: { kind: 'set', data: `${SWAP}${POWER}` },
      ownership: { previous: user, written: `${SWAP}${POWER}` }
    })
    const second = planWindowsGpuPreference('high-performance', `${SWAP}${POWER}`, first.ownership)
    expect(second.ownership).toEqual({ previous: user, written: `${SWAP}${PERF}` })
    expect(planWindowsGpuPreference('auto', `${SWAP}${PERF}`, second.ownership)).toEqual({
      action: { kind: 'set', data: user },
      ownership: null
    })
  })

  it('on auto removes only GpuPreference when it was absent, deleting the value only when empty', () => {
    const alone = planWindowsGpuPreference('high-performance', null, null).ownership
    expect(planWindowsGpuPreference('auto', PERF, alone)).toEqual({
      action: { kind: 'delete' },
      ownership: null
    })
    const withSwap = planWindowsGpuPreference('high-performance', SWAP, null).ownership
    expect(planWindowsGpuPreference('auto', `${SWAP}${PERF}`, withSwap)).toEqual({
      action: { kind: 'set', data: SWAP },
      ownership: null
    })
  })

  it('gives a GpuPreference changed in Windows Settings back to the user', () => {
    const owned = { previous: null, written: POWER }
    // The user picked high performance in Windows after Orca wrote power saving.
    expect(planWindowsGpuPreference('high-performance', PERF, owned)).toEqual({
      action: { kind: 'none' },
      ownership: { previous: PERF, written: PERF, userOwned: true }
    })
    expect(planWindowsGpuPreference('auto', PERF, owned)).toEqual({
      action: { kind: 'none' },
      ownership: null
    })
  })

  it('leaves a choice made in Windows alone at every startup until the user picks one in Orca', () => {
    const atStartup = (
      current: string | null,
      owned: Parameters<typeof planWindowsGpuPreference>[2]
    ) => planWindowsGpuPreference('low-power', current, owned, 'startup')
    // Picked high performance in Windows, or removed the entry there, after Orca wrote power saving.
    for (const current of [PERF, null]) {
      const first = atStartup(current, { previous: null, written: POWER })
      expect(first.action).toEqual({ kind: 'none' })
      expect(atStartup(current, first.ownership)).toEqual(first)
      expect(planWindowsGpuPreference('low-power', current, first.ownership)).toEqual({
        action: { kind: 'set', data: POWER },
        ownership: { previous: current, written: POWER }
      })
    }
    // Windows already held the value picked in Orca, then the user changed it there.
    const matching = planWindowsGpuPreference('low-power', POWER, null)
    expect(atStartup(PERF, matching.ownership).action).toEqual({ kind: 'none' })
  })

  it('remembers a choice made in Windows while another profile on Automatic starts', () => {
    const owned = { previous: null, written: POWER }
    const auto = planWindowsGpuPreference('auto', PERF, owned, 'startup')
    expect(auto.action).toEqual({ kind: 'none' })
    expect(planWindowsGpuPreference('low-power', PERF, auto.ownership, 'startup').action).toEqual({
      kind: 'none'
    })
  })

  it('still writes at startup for an exe with no entry yet, and retries an interrupted write', () => {
    const written = {
      action: { kind: 'set', data: PERF },
      ownership: { previous: null, written: PERF }
    }
    expect(planWindowsGpuPreference('high-performance', null, null, 'startup')).toEqual(written)
    const interim = { previous: null, written: '', pendingWritten: PERF }
    expect(planWindowsGpuPreference('high-performance', null, interim, 'startup')).toEqual(written)
  })

  it('keeps ownership of a value that still matches, refreshing what it wrote', () => {
    const owned = { previous: SWAP, written: `${SWAP}${PERF}` }
    // Windows reordered the flags and added one since Orca wrote them.
    const current = `${PERF}${SWAP}DisableFlip=1;`
    expect(planWindowsGpuPreference('high-performance', current, owned)).toEqual({
      action: { kind: 'none' },
      ownership: { previous: SWAP, written: current }
    })
  })

  it('replaces an empty GpuPreference it did not write and records it as the original', () => {
    expect(planWindowsGpuPreference('high-performance', 'GpuPreference=;', null)).toEqual({
      action: { kind: 'set', data: PERF },
      ownership: { previous: 'GpuPreference=;', written: PERF }
    })
  })

  describe('after an interrupted sync (interim state: written = old value, pendingWritten = new)', () => {
    const user = `${SWAP}GpuPreference=0;`
    const interim = { previous: user, written: `${SWAP}${POWER}`, pendingWritten: `${SWAP}${PERF}` }

    it('still owns the new value when the crash came after a successful write', () => {
      expect(planWindowsGpuPreference('high-performance', `${SWAP}${PERF}`, interim)).toEqual({
        action: { kind: 'none' },
        ownership: { previous: user, written: `${SWAP}${PERF}` }
      })
      expect(planWindowsGpuPreference('auto', `${SWAP}${PERF}`, interim)).toEqual({
        action: { kind: 'set', data: user },
        ownership: null
      })
    })

    it('still owns the old value when reg.exe failed, and retries', () => {
      expect(planWindowsGpuPreference('high-performance', `${SWAP}${POWER}`, interim)).toEqual({
        action: { kind: 'set', data: `${SWAP}${PERF}` },
        ownership: { previous: user, written: `${SWAP}${PERF}` }
      })
    })

    it('drops ownership when the user picked a third value', () => {
      const third = `${SWAP}GpuPreference=3;`
      expect(planWindowsGpuPreference('auto', third, interim)).toEqual({
        action: { kind: 'none' },
        ownership: null
      })
    })
  })

  it('does not rewrite a value that already has the original GpuPreference', () => {
    const owned = { previous: 'GpuPreference = 1 ;', written: POWER }
    expect(planWindowsGpuPreference('auto', `${POWER}${SWAP}`, owned)).toEqual({
      action: { kind: 'none' },
      ownership: null
    })
  })

  it('does not claim a matching value it did not write', () => {
    expect(planWindowsGpuPreference('high-performance', `${SWAP}${PERF}`, null)).toEqual({
      action: { kind: 'none' },
      ownership: { previous: `${SWAP}${PERF}`, written: `${SWAP}${PERF}`, userOwned: true }
    })
  })
})

describe('windows gpu preference state', () => {
  it('round-trips ownership and refuses unreadable files', () => {
    const entries = {
      'c:\\orca\\orca.exe': { previous: null, written: PERF },
      'c:\\old\\orca.exe': { previous: SWAP, written: SWAP, pendingWritten: `${SWAP}${POWER}` },
      'c:\\mine\\orca.exe': { previous: PERF, written: PERF, userOwned: true as const }
    }
    expect(parseWindowsGpuPreferenceState(serializeWindowsGpuPreferenceState(entries))).toEqual(
      entries
    )
    // Registry value names ignore case, so entries are keyed by the lower-case exe path.
    expect(
      parseWindowsGpuPreferenceState(
        serializeWindowsGpuPreferenceState({
          'C:\\Orca\\Orca.exe': { previous: null, written: PERF }
        })
      )
    ).toEqual({
      [windowsGpuPreferenceStateKey('C:\\Orca\\Orca.exe')]: { previous: null, written: PERF }
    })
    expect(
      parseWindowsGpuPreferenceState(
        '{"schemeVersion":1,"entries":{"a":{"previous":1,"written":"x"},"b":{"previous":null,"written":"y"}}}'
      )
    ).toEqual({ b: { previous: null, written: 'y' } })
    expect(parseWindowsGpuPreferenceState('not json')).toBeNull()
    expect(parseWindowsGpuPreferenceState('{"schemeVersion":9,"entries":{}}')).toBeNull()
  })
})
