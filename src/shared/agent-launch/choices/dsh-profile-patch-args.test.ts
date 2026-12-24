import { describe, expect, it } from 'vitest'
import { tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
import {
  addDshPatchArg,
  quoteDshArgToken,
  readDshProfileAndPatches,
  removeDshPatchArg,
  setDshProfileArg,
  updateDshProfileAndPatches,
  validateDshProfileName
} from './dsh-profile-patch-args'

describe('dsh profile and patch arguments codec', () => {
  it('round-trips profile and repeatable patches while preserving unrelated flags and explicit acp on patch edits', () => {
    const initial =
      '--profile web --patch ~/.dsh/providers.yml --patch "/Users/me/My Patches/custom.yml" --host 127.0.0.1 -- --patch ignored.yml'
    expect(readDshProfileAndPatches(initial, 'posix')).toEqual({
      profile: 'web',
      patches: ['~/.dsh/providers.yml', '/Users/me/My Patches/custom.yml']
    })

    const withAnotherPatch = addDshPatchArg(initial, '/tmp/extra.yml', 'posix')
    expect(withAnotherPatch).toBe(
      '--profile web --patch ~/.dsh/providers.yml --patch "/Users/me/My Patches/custom.yml" --patch /tmp/extra.yml --host 127.0.0.1 -- --patch ignored.yml'
    )

    const removedMiddle = removeDshPatchArg(
      withAnotherPatch,
      '/Users/me/My Patches/custom.yml',
      1,
      'posix'
    )
    expect(removedMiddle).toBe(
      '--profile web --patch ~/.dsh/providers.yml --patch /tmp/extra.yml --host 127.0.0.1 -- --patch ignored.yml'
    )

    // Explicit `--profile acp` stays intact across patch-only edits until the operator explicitly resets profile.
    const explicitAcp = '--profile acp --host 127.0.0.1'
    expect(readDshProfileAndPatches(explicitAcp, 'posix')).toEqual({
      profile: 'acp',
      patches: []
    })
    const explicitAcpWithPatch = addDshPatchArg(explicitAcp, '/tmp/extra.yml', 'posix')
    expect(explicitAcpWithPatch).toBe('--profile acp --patch /tmp/extra.yml --host 127.0.0.1')

    const resetProfile = setDshProfileArg(explicitAcpWithPatch, '', 'posix')
    expect(resetProfile).toBe('--patch /tmp/extra.yml --host 127.0.0.1')
  })

  it('preserves POSIX escaped spaces, backslashes, mixed quotes, and hyphen-prefixed operands', () => {
    const withEscapedSpace = '--patch ./my\\ overlay.yml --flag ./raw\\arg'
    expect(readDshProfileAndPatches(withEscapedSpace, 'posix')).toEqual({
      profile: '',
      patches: ['./my overlay.yml']
    })
    const addedAfterEscaped = addDshPatchArg(withEscapedSpace, './new.yml', 'posix')
    expect(addedAfterEscaped).toBe('--patch ./my\\ overlay.yml --patch ./new.yml --flag ./raw\\arg')
    expect(removeDshPatchArg(addedAfterEscaped, './my overlay.yml', 1, 'posix')).toBe(
      '--patch ./new.yml --flag ./raw\\arg'
    )

    const posixPatch = './a\\b.yml'
    const mixedQuotes = `a'b"c.yml`
    const hyphenPatch = '-custom.yml'
    let args = addDshPatchArg("--flag './keep\\raw'", posixPatch, 'posix')
    args = addDshPatchArg(args, mixedQuotes, 'posix')
    args = addDshPatchArg(args, hyphenPatch, 'posix')

    expect(args).toContain("--flag './keep\\raw'")
    const posixLaunch = tokenizeStartupCommand(`dsh ${args}`, 'posix')
    expect(posixLaunch.ok).toBe(true)
    if (posixLaunch.ok) {
      expect(posixLaunch.tokens).toContain(posixPatch)
      expect(posixLaunch.tokens).toContain(mixedQuotes)
      expect(posixLaunch.tokens).toContain(`--patch=${hyphenPatch}`)
      expect(posixLaunch.tokens).toContain('./keep\\raw')
    }
    expect(readDshProfileAndPatches(args, 'posix')).toEqual({
      profile: '',
      patches: [posixPatch, mixedQuotes, hyphenPatch]
    })
  })

  it('quotes Windows PowerShell and cmd metacharacters safely without expansion', () => {
    const psDangerous = 'C:\\Users\\me\\$env:USER\\`n;calc\\patch.yml'
    const psEncoded = addDshPatchArg('', psDangerous, 'powershell')
    expect(psEncoded).toBe(`--patch '${psDangerous}'`)
    const psTokens = tokenizeStartupCommand(`dsh ${psEncoded}`, 'powershell')
    expect(psTokens.ok).toBe(true)
    if (psTokens.ok) {
      expect(psTokens.tokens).toEqual(['dsh', '--patch', psDangerous])
      expect(psTokens.spans.every((span) => !span.shellExpands && !span.divergesFromShell)).toBe(
        true
      )
    }
    expect(readDshProfileAndPatches(psEncoded, 'powershell').patches).toEqual([psDangerous])

    const cmdDangerous = 'C:\\Users\\me\\%USERPROFILE%&calc.yml'
    const cmdQuoted = quoteDshArgToken(cmdDangerous, 'cmd')
    expect(cmdQuoted).toContain('^%')
    const cmdEncoded = addDshPatchArg('', cmdDangerous, 'cmd')
    expect(readDshProfileAndPatches(cmdEncoded, 'cmd').patches).toEqual([cmdDangerous])
  })

  it('resolves patch removal by value and occurrence against concurrent argument insertions', () => {
    const latestArgs = '--patch prepended.yml --patch dup.yml --patch dup.yml --host 127.0.0.1'
    expect(removeDshPatchArg(latestArgs, 'dup.yml', 1, 'posix')).toBe(
      '--patch prepended.yml --patch dup.yml --host 127.0.0.1'
    )
    expect(removeDshPatchArg(latestArgs, 'missing.yml', 1, 'posix')).toBe(latestArgs)
  })

  it('flags reserved desktop profiles, path traversal, duplicate profiles, missing values, and unclosed quotes', () => {
    expect(validateDshProfileName('desktop')).toBe('desktop')
    expect(validateDshProfileName('DESKTOP')).toBe('desktop')
    expect(validateDshProfileName('../evil')).toBe('invalid')
    expect(validateDshProfileName('a/b')).toBe('invalid')
    expect(validateDshProfileName('web')).toBeNull()

    expect(readDshProfileAndPatches('--profile desktop', 'posix').problem).toBe('desktopProfile')
    expect(readDshProfileAndPatches('--profile web --profile custom', 'posix').problem).toBe(
      'multipleProfiles'
    )
    expect(readDshProfileAndPatches('--profile --patch a.yml', 'posix').problem).toBe(
      'missingProfileValue'
    )
    expect(readDshProfileAndPatches('--patch', 'posix').problem).toBe('missingPatchValue')
    expect(readDshProfileAndPatches('--patch "unclosed', 'posix').problem).toBe('unclosedQuote')
    expect(addDshPatchArg('--patch "unclosed', 'a.yml', 'posix')).toBe('--patch "unclosed')
    expect(
      updateDshProfileAndPatches('--profile web --profile custom', { profile: 'web', patches: [] })
    ).toBe('--profile web')
  })
})
