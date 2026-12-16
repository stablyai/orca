import { describe, expect, it } from 'vitest'
import { parseShellArgs } from '../../shell-args'
import {
  addDshPatchArg,
  readDshProfileAndPatches,
  removeDshPatchArg,
  setDshProfileArg,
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

  it('losslessly preserves mixed single/double quotes and hyphen-prefixed operands', () => {
    const mixedQuotePatch = `/tmp/Bob's "providers".yml`
    const mixedQuoteUnrelated = `note="a'b"`
    const rawInput = `--flag "note="'"'"a'b"'"'`
    expect(parseShellArgs(rawInput)).toEqual(['--flag', mixedQuoteUnrelated])

    const encoded = updateDshProfileAndPatches(rawInput, {
      profile: '-custom',
      patches: ['-overlay.yml', '-my overlay.yml', mixedQuotePatch]
    })

    expect(readDshProfileAndPatches(encoded)).toEqual({
      profile: '-custom',
      patches: ['-overlay.yml', '-my overlay.yml', mixedQuotePatch]
    })
    expect(parseShellArgs(encoded)).toContain(mixedQuoteUnrelated)
  })

  it('applies single-field overlay transforms on top of concurrent unrelated flag edits', () => {
    const withRawEdit = '--profile web --patch a.yml --host localhost'
    expect(removeDshPatchArg(withRawEdit, 0)).toBe('--profile web --host localhost')
    expect(addDshPatchArg(withRawEdit, 'b.yml')).toBe(
      '--profile web --patch a.yml --patch b.yml --host localhost'
    )
    expect(setDshProfileArg(withRawEdit, 'custom')).toBe(
      '--profile custom --patch a.yml --host localhost'
    )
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
})
