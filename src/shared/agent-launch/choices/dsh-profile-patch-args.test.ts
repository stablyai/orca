import { describe, expect, it } from 'vitest'
import { parseShellArgs } from '../../shell-args'
import { tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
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
    const updated = updateDshProfileAndPatches(
      initial,
      {
        profile: 'custom-acp',
        patches: ['~/providers.yml', '/Users/floatshell/My Configs/extra.yml']
      },
      'darwin'
    )

    expect(updated).toBe(
      "--profile custom-acp --patch ~/providers.yml --patch '/Users/floatshell/My Configs/extra.yml' --resume sess-1 --port 3080 -- --inner-flag value"
    )
    expect(readDshProfileAndPatches(updated)).toEqual({
      profile: 'custom-acp',
      patches: ['~/providers.yml', '/Users/floatshell/My Configs/extra.yml']
    })

    // Resetting profile to `acp` omits `--profile` while keeping patches and unrelated flags.
    const resetProfile = updateDshProfileAndPatches(
      updated,
      {
        profile: 'acp',
        patches: ['~/providers.yml']
      },
      'darwin'
    )
    expect(resetProfile).toBe(
      '--patch ~/providers.yml --resume sess-1 --port 3080 -- --inner-flag value'
    )
    expect(readDshProfileAndPatches(resetProfile)).toEqual({
      profile: '',
      patches: ['~/providers.yml']
    })
  })

  it('losslessly preserves mixed quotes, POSIX backslashes, Windows paths, and hyphen-prefixed operands', () => {
    const mixedQuotePatch = `/tmp/Bob's "providers".yml`
    const backslashPatch = './a\\b.yml'
    const rawInput = `--flag './keep\\slash' --note "a'b"`

    const encodedPosix = updateDshProfileAndPatches(
      rawInput,
      {
        profile: '-custom',
        patches: ['-overlay.yml', '-my overlay.yml', mixedQuotePatch, backslashPatch]
      },
      'linux'
    )
    expect(readDshProfileAndPatches(encodedPosix)).toEqual({
      profile: '-custom',
      patches: ['-overlay.yml', '-my overlay.yml', mixedQuotePatch, backslashPatch]
    })
    // Untouched retained tokens keep their exact source quoting, and POSIX launch tokenization keeps backslashes literal.
    expect(encodedPosix).toContain(`--flag './keep\\slash'`)
    const posixLaunch = tokenizeStartupCommand(`dsh ${encodedPosix}`, 'posix')
    expect(posixLaunch.ok).toBe(true)
    if (posixLaunch.ok) {
      expect(posixLaunch.tokens).toContain(backslashPatch)
      expect(posixLaunch.tokens).toContain(mixedQuotePatch)
      expect(posixLaunch.tokens).toContain('./keep\\slash')
    }

    const winPatch = 'C:\\Users\\floatshell\\My Configs\\providers.yml'
    const encodedWin = addDshPatchArg('--profile web', winPatch, 'win32')
    expect(readDshProfileAndPatches(encodedWin)).toEqual({
      profile: 'web',
      patches: [winPatch]
    })
    expect(parseShellArgs(encodedWin)).toContain(winPatch)
  })

  it('resolves patch removal by value and occurrence against concurrent argument insertions', () => {
    // User clicked Remove on `b.yml` (#1) while raw Arguments prepended `x.yml`.
    const withPrependedPatch =
      '--profile web --patch x.yml --patch a.yml --patch b.yml --host localhost'
    expect(removeDshPatchArg(withPrependedPatch, 'b.yml', 1, 'darwin')).toBe(
      '--profile web --patch x.yml --patch a.yml --host localhost'
    )
    // Missing selection is a safe no-op rather than removing another patch.
    expect(removeDshPatchArg(withPrependedPatch, 'gone.yml', 1, 'darwin')).toBe(withPrependedPatch)
    expect(addDshPatchArg('--profile web --patch a.yml --host localhost', 'b.yml', 'darwin')).toBe(
      '--profile web --patch a.yml --patch b.yml --host localhost'
    )
    expect(
      setDshProfileArg('--profile web --patch a.yml --host localhost', 'custom', 'darwin')
    ).toBe('--profile custom --patch a.yml --host localhost')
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
