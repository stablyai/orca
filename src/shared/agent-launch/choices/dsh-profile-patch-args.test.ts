import { describe, expect, it } from 'vitest'
import {
  formatDshAcpChatCommand,
  readDshProfileAndPatches,
  updateDshProfileAndPatches,
  validateDshProfileName
} from './dsh-profile-patch-args'

describe('dsh profile and patch arguments codec', () => {
  it('round-trips profile and repeatable patches while preserving unrelated flags and quoted paths', () => {
    const initial = '--resume sess-1 --port 3080 -- --inner-flag value'
    const updated = updateDshProfileAndPatches(initial, {
      profile: 'custom-acp',
      patches: ['~/providers.yml', '/Users/floatshell/My Configs/extra.yml']
    })

    expect(updated).toBe(
      '--profile custom-acp --patch ~/providers.yml --patch "/Users/floatshell/My Configs/extra.yml" --resume sess-1 --port 3080 -- --inner-flag value'
    )
    expect(readDshProfileAndPatches(updated)).toEqual({
      profile: 'custom-acp',
      patches: ['~/providers.yml', '/Users/floatshell/My Configs/extra.yml']
    })

    // Resetting profile to `acp` omits `--profile` while keeping patches and unrelated flags.
    const resetProfile = updateDshProfileAndPatches(updated, {
      profile: 'acp',
      patches: ['~/providers.yml']
    })
    expect(resetProfile).toBe(
      '--patch ~/providers.yml --resume sess-1 --port 3080 -- --inner-flag value'
    )
    expect(readDshProfileAndPatches(resetProfile)).toEqual({
      profile: '',
      patches: ['~/providers.yml']
    })
  })

  it('flags reserved desktop profiles, path traversal, duplicate profiles, and missing values', () => {
    expect(validateDshProfileName('')).toBeNull()
    expect(validateDshProfileName('web')).toBeNull()
    expect(validateDshProfileName('desktop')).toBe('desktop')
    expect(validateDshProfileName('DESKTOP')).toBe('desktop')
    expect(validateDshProfileName('../escape')).toBe('invalid')
    expect(validateDshProfileName('a/b')).toBe('invalid')
    expect(validateDshProfileName('a\\b')).toBe('invalid')

    expect(readDshProfileAndPatches('--profile desktop').problem).toBe('desktopProfile')
    expect(readDshProfileAndPatches('--profile ../bad').problem).toBe('invalidProfile')
    expect(readDshProfileAndPatches('--profile a --profile b').problem).toBe('multipleProfiles')
    expect(readDshProfileAndPatches('--profile').problem).toBe('missingProfileValue')
    expect(readDshProfileAndPatches('--patch').problem).toBe('missingPatchValue')
  })

  it('formats the effective ACP chat command preview for default and customized overlays', () => {
    expect(formatDshAcpChatCommand('')).toBe('dsh --profile acp')
    expect(
      formatDshAcpChatCommand('--profile web --patch "~/my providers.yml" --resume ignored')
    ).toBe('dsh --profile web --patch "~/my providers.yml"')
    expect(formatDshAcpChatCommand('--profile desktop --patch ~/a.yml')).toBe(
      'dsh --profile acp --patch ~/a.yml'
    )
  })
})
