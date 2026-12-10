import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { resolveConsent, telemetryAtLaunch, telemetryWithOptIn } from './consent'

const ENV = [
  'DO_NOT_TRACK',
  'ORCA_TELEMETRY_DISABLED',
  'CI',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'TRAVIS',
  'BUILDKITE',
  'JENKINS_URL',
  'TEAMCITY_VERSION'
]
const settings = (telemetry: GlobalSettings['telemetry']): GlobalSettings => ({
  ...getDefaultSettings('/home'),
  telemetry
})
// Local noon keeps the local calendar day stable in any time zone.
const noon = (day: number) => new Date(2026, 10, day, 12)

afterEach(() => vi.unstubAllEnvs())

it('blocks telemetry in privacy mode without changing consent', () => {
  for (const name of ENV) {
    vi.stubEnv(name, '')
  }
  const optedIn = settings({ optedIn: true, installId: 'i', existedBeforeTelemetryRelease: false })
  expect(resolveConsent({ ...optedIn, privacyModeEnabled: true })).toEqual({
    effective: 'disabled',
    reason: 'privacy_mode'
  })
  expect(resolveConsent(optedIn)).toEqual({ effective: 'enabled' })
  const privateSettings = { ...optedIn, privacyModeEnabled: true }
  const changed = telemetryWithOptIn(privateSettings, true, noon(19))
  expect(changed.sharingWasOff).toBe(true)
  expect(telemetryAtLaunch({ ...optedIn, telemetry: changed }, noon(20))?.sharingResumedDay).toBe(
    '2026-11-20'
  )
})

describe('sharing resumed day', () => {
  it('stamps the day sharing is on again after any launch or toggle saw it off', () => {
    for (const name of ENV) {
      vi.stubEnv(name, '')
    }
    let t: GlobalSettings['telemetry'] = {
      optedIn: true,
      installId: 'i',
      existedBeforeTelemetryRelease: false
    }
    // After an upgrade, earlier launches may have had sharing off, so the first launch stamps.
    t = telemetryAtLaunch(settings(t), noon(19)) ?? t
    expect(t.sharingResumedDay).toBe('2026-11-19')
    expect(telemetryAtLaunch(settings(t), noon(19))).toBeNull()

    vi.stubEnv('DO_NOT_TRACK', '1')
    t = telemetryAtLaunch(settings(t), noon(20)) ?? t
    // Toggling on while the env var still blocks sharing leaves the next clean launch to stamp.
    t = telemetryWithOptIn(settings({ ...t, optedIn: false }), true, noon(21))
    vi.stubEnv('DO_NOT_TRACK', '')
    t = telemetryAtLaunch(settings(t), noon(23)) ?? t
    expect(t.sharingResumedDay).toBe('2026-11-23')
    expect(telemetryAtLaunch(settings(t), noon(24))).toBeNull()

    t = telemetryWithOptIn(settings(t), false, noon(25))
    t = telemetryWithOptIn(settings(t), true, noon(26))
    expect(t.sharingResumedDay).toBe('2026-11-26')
  })
})
