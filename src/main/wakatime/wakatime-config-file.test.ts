import { describe, expect, it } from 'vitest'
import {
  isValidWakaTimeApiKey,
  normalizeWakaTimeApiUrl,
  parseIniConfig,
  upsertIniSetting
} from './wakatime-config-file'

const SAMPLE_UUID = '12345678-1234-4123-8123-123456789abc'
const SAMPLE_WAKA_KEY = ['waka', SAMPLE_UUID].join('_')

describe('wakatime-config-file', () => {
  it('normalizes API URLs by stripping heartbeat suffixes and trailing slashes', () => {
    expect(normalizeWakaTimeApiUrl('')).toBe('https://api.wakatime.com/api/v1')
    expect(
      normalizeWakaTimeApiUrl('https://api.wakatime.com/api/v1/users/current/heartbeats.bulk')
    ).toBe('https://api.wakatime.com/api/v1')
    expect(normalizeWakaTimeApiUrl('https://wakapi.example.com/api/heartbeat/')).toBe(
      'https://wakapi.example.com/api'
    )
  })

  it('validates WakaTime UUID keys strictly and allows custom tokens on self-hosted URLs', () => {
    expect(isValidWakaTimeApiKey(SAMPLE_WAKA_KEY)).toBe(true)
    expect(isValidWakaTimeApiKey(SAMPLE_UUID)).toBe(true)
    expect(isValidWakaTimeApiKey('not-a-uuid')).toBe(false)
    expect(isValidWakaTimeApiKey('my-wakapi-custom-token', 'https://wakapi.example.com/api')).toBe(
      true
    )
  })

  it('round-trips INI settings while preserving existing sections and keys', () => {
    let content = ''
    content = upsertIniSetting(content, 'settings', 'api_key', SAMPLE_WAKA_KEY)
    content = upsertIniSetting(content, 'settings', 'debug', 'true')
    content = upsertIniSetting(content, 'internal', 'cli_version', 'v1.100.0')
    content = upsertIniSetting(content, 'settings', 'debug', 'false')

    const parsed = parseIniConfig(content)
    expect(parsed.settings.api_key).toBe(SAMPLE_WAKA_KEY)
    expect(parsed.settings.debug).toBe('false')
    expect(parsed.internal.cli_version).toBe('v1.100.0')
  })
})
