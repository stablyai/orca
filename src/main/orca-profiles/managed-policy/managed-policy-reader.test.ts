import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseRawManagedPolicy } from '../../../shared/orca-profiles/orca-managed-policy'
import {
  getMacOsManagedPreferencesPaths,
  hasWindowsSubkey,
  parseWindowsRegQueryOutput
} from './managed-policy-paths'
import {
  loadManagedPolicy,
  readLinuxManagedPolicyFromPath,
  readWindowsManagedPolicy,
  type WindowsRegQueryResult
} from './managed-policy-reader'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('managed-policy-paths', () => {
  it('parses Windows reg.exe query output including REG_DWORD and REG_MULTI_SZ', () => {
    const stdout = [
      '',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\\Orca',
      '    RequireSignIn    REG_DWORD    0x1',
      '    AllowedOrgIds    REG_MULTI_SZ    org_acme\\0org_beta',
      '    SsoDomainHint    REG_SZ    acme.com',
      '    OfflineGraceHours    REG_DWORD    0x30',
      ''
    ].join('\r\n')
    expect(parseWindowsRegQueryOutput(stdout)).toEqual({
      RequireSignIn: 1,
      AllowedOrgIds: ['org_acme', 'org_beta'],
      SsoDomainHint: 'acme.com',
      OfflineGraceHours: 48
    })

    // Empty REG_SZ values must be preserved (not dropped) so validation fails closed if invalid.
    expect(
      parseWindowsRegQueryOutput(
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\\Orca\r\n    RequireSignIn    REG_SZ    \r\n'
      )
    ).toEqual({ RequireSignIn: '' })

    expect(
      hasWindowsSubkey(
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\r\n',
        'StablyAI',
        'HKLM\\SOFTWARE\\Policies'
      )
    ).toBe(true)
    expect(
      hasWindowsSubkey(
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\n',
        'StablyAI',
        'HKLM\\SOFTWARE\\Policies'
      )
    ).toBe(false)
    // Indented value lines and non-HKLM lines must never mimic a subkey even if their value ends with \StablyAI.
    expect(
      hasWindowsSubkey(
        [
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies',
          '    VendorPath    REG_SZ    C:\\ProgramData\\StablyAI',
          'HKEY_CURRENT_USER\\SOFTWARE\\Policies\\StablyAI',
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Other\\StablyAI'
        ].join('\r\n'),
        'StablyAI',
        'HKLM\\SOFTWARE\\Policies'
      )
    ).toBe(false)
    expect(
      hasWindowsSubkey('    VendorPath    REG_SZ    C:\\ProgramData\\StablyAI\r\n', 'StablyAI')
    ).toBe(false)
    expect(
      hasWindowsSubkey('HKLM\\SOFTWARE\\Policies\\StablyAI    REG_SZ    value\r\n', 'StablyAI')
    ).toBe(false)
  })

  it('orders machine-level macOS managed prefs first and rejects path-traversal usernames', () => {
    expect(getMacOsManagedPreferencesPaths('alice')).toEqual([
      '/Library/Managed Preferences/com.stablyai.orca.plist',
      '/Library/Managed Preferences/alice/com.stablyai.orca.plist'
    ])
    expect(getMacOsManagedPreferencesPaths('../root')).toEqual([
      '/Library/Managed Preferences/com.stablyai.orca.plist'
    ])
  })
})

describe('readLinuxManagedPolicyFromPath', () => {
  it.skipIf(process.platform === 'win32')(
    'returns none when file is absent and fails closed on symlinks or group-writable files',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-mdm-test-'))
      tempDirs.push(dir)

      expect(await readLinuxManagedPolicyFromPath(join(dir, 'missing.json'))).toEqual({
        status: 'none'
      })

      const target = join(dir, 'real.json')
      await writeFile(target, JSON.stringify({ requireSignIn: true, allowedOrgIds: ['org_acme'] }))
      await chmod(target, 0o644)

      const link = join(dir, 'link.json')
      await symlink(target, link)
      expect((await readLinuxManagedPolicyFromPath(link, { requireRootOwner: false })).status).toBe(
        'invalid'
      )

      await chmod(target, 0o664)
      expect(
        (await readLinuxManagedPolicyFromPath(target, { requireRootOwner: false })).status
      ).toBe('invalid')

      await chmod(target, 0o644)
      expect(await readLinuxManagedPolicyFromPath(target, { requireRootOwner: false })).toEqual({
        status: 'active',
        policy: {
          requireSignIn: true,
          allowedOrgIds: ['org_acme'],
          offlineGraceHours: 72,
          source: 'linux-etc'
        }
      })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'reads a policy file that starts with a UTF-8 BOM',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-mdm-test-'))
      tempDirs.push(dir)
      const target = join(dir, 'managed-policy.json')
      await writeFile(target, `\uFEFF${JSON.stringify({ requireSignIn: true })}`)
      await chmod(target, 0o644)

      expect(await readLinuxManagedPolicyFromPath(target, { requireRootOwner: false })).toEqual({
        status: 'active',
        policy: { requireSignIn: true, offlineGraceHours: 72, source: 'linux-etc' }
      })
    }
  )
})

describe('readWindowsManagedPolicy restricted child key and empty row handling', () => {
  const ok = (stdout: string): WindowsRegQueryResult => ({ code: 0, stdout, timedOut: false })
  const fail = (): WindowsRegQueryResult => ({ code: 1, stdout: '', timedOut: false })

  it('returns none when HKLM\\SOFTWARE\\Policies has no StablyAI subkey', async () => {
    const result = await readWindowsManagedPolicy(undefined, async (key) =>
      key === 'HKLM\\SOFTWARE\\Policies'
        ? ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\n')
        : fail()
    )
    expect(result).toEqual({ status: 'none' })
  })

  it('fails closed when StablyAI\\Orca subkey exists but querying it fails (restricted ACL)', async () => {
    const result = await readWindowsManagedPolicy(undefined, async (key) => {
      if (key === 'HKLM\\SOFTWARE\\Policies') {
        return ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\r\n')
      }
      if (key === 'HKLM\\SOFTWARE\\Policies\\StablyAI') {
        return ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\\Orca\r\n')
      }
      return fail()
    })
    expect(result.status).toBe('invalid')
  })

  it('fails closed when StablyAI\\Orca key exists with no values', async () => {
    const result = await readWindowsManagedPolicy(undefined, async () =>
      ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\\Orca\r\n')
    )
    expect(result.status).toBe('invalid')
  })
})

describe('readWindowsManagedPolicy native fallback when reg.exe is blocked or slow', () => {
  const regExeBlocked = async (): Promise<WindowsRegQueryResult> => {
    throw new Error('spawn blocked by AppLocker')
  }
  const regExeSlow = async (): Promise<WindowsRegQueryResult> => ({
    code: null,
    stdout: '',
    timedOut: true
  })

  it('does not lock out an unmanaged host when reg.exe cannot be spawned', async () => {
    const result = await readWindowsManagedPolicy(undefined, regExeBlocked, () => null)
    expect(result).toEqual({ status: 'none' })
  })

  it('does not lock out an unmanaged host when reg.exe fails on every key including the Policies root', async () => {
    const result = await readWindowsManagedPolicy(
      undefined,
      async () => ({ code: 1, stdout: '', timedOut: false }),
      () => null
    )
    expect(result).toEqual({ status: 'none' })
  })

  it('still enforces a present policy through the native registry when reg.exe times out', async () => {
    const result = await readWindowsManagedPolicy(undefined, regExeSlow, (path) => {
      expect(path).toBe('SOFTWARE\\Policies\\StablyAI\\Orca')
      return {
        RequireSignIn: { name: 'RequireSignIn', type: 4, value: 1 },
        AllowedOrgIds: { name: 'AllowedOrgIds', type: 7, value: ['org_acme'] },
        SsoDomainHint: { name: 'SsoDomainHint', type: 1, value: 'acme.com' }
      }
    })
    expect(result).toEqual({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        ssoDomainHint: 'acme.com',
        offlineGraceHours: 72,
        source: 'windows-registry'
      }
    })
  })

  it('fails closed when a native policy value has an unsupported registry type', async () => {
    const result = await readWindowsManagedPolicy(undefined, regExeBlocked, () => ({
      RequireSignIn: { name: 'RequireSignIn', type: 3, value: [1] }
    }))
    expect(result.status).toBe('invalid')
  })

  it('falls back to native registry when reg.exe truncates Policies root or vendor subkey output', async () => {
    const nativePolicy = {
      RequireSignIn: { name: 'RequireSignIn', type: 4, value: 1 },
      AllowedOrgIds: { name: 'AllowedOrgIds', type: 7, value: ['org_acme'] }
    }
    const truncatedPoliciesRoot = await readWindowsManagedPolicy(
      undefined,
      async (key) =>
        key === 'HKLM\\SOFTWARE\\Policies'
          ? {
              code: 0,
              stdout: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\n',
              timedOut: false,
              outputTruncated: true
            }
          : { code: 1, stdout: '', timedOut: false },
      () => nativePolicy
    )
    expect(truncatedPoliciesRoot.status).toBe('active')

    const truncatedVendorKey = await readWindowsManagedPolicy(
      undefined,
      async (key) => {
        if (key === 'HKLM\\SOFTWARE\\Policies') {
          return {
            code: 0,
            stdout: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\r\n',
            timedOut: false
          }
        }
        if (key === 'HKLM\\SOFTWARE\\Policies\\StablyAI') {
          return {
            code: 0,
            stdout: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\\Other\r\n',
            timedOut: false,
            outputTruncated: true
          }
        }
        return { code: 1, stdout: '', timedOut: false }
      },
      () => nativePolicy
    )
    expect(truncatedVendorKey.status).toBe('active')

    const truncatedPolicyKey = await readWindowsManagedPolicy(
      undefined,
      async () => ({
        code: 0,
        stdout:
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\\Orca\r\n    RequireSignIn    REG_DWORD    0x1\r\n',
        timedOut: false,
        outputTruncated: true
      }),
      () => nativePolicy
    )
    expect(truncatedPolicyKey.status).toBe('active')
  })

  it('fails closed when both reg.exe and the native registry are unavailable', async () => {
    const result = await readWindowsManagedPolicy(undefined, regExeBlocked, () => {
      throw new Error('addon missing')
    })
    expect(result.status).toBe('invalid')
  })
})

describe('loadManagedPolicy dev override security boundary', () => {
  it('ignores ORCA_MANAGED_POLICY_JSON in packaged builds', async () => {
    const result = await loadManagedPolicy({
      platform: 'freebsd',
      packaged: true,
      env: { ORCA_MANAGED_POLICY_JSON: JSON.stringify({ requireSignIn: true }) }
    })
    expect(result).toEqual({ status: 'none' })
  })

  it('accepts ORCA_MANAGED_POLICY_JSON in unpackaged dev builds', async () => {
    const result = await loadManagedPolicy({
      platform: 'freebsd',
      packaged: false,
      env: { ORCA_MANAGED_POLICY_JSON: JSON.stringify({ allowedOrgIds: ['org_acme'] }) }
    })
    expect(result).toEqual({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: 72,
        source: 'dev-override'
      }
    })
  })
})

describe('managed policy update keys', () => {
  it.each<
    [
      string,
      Record<string, unknown>,
      { status: 'active' | 'none' | 'invalid'; updates?: Record<string, unknown> }
    ]
  >([
    [
      'disableUpdates bool true activates policy without requireSignIn',
      { disableUpdates: true },
      { status: 'active', updates: { disableUpdates: true } }
    ],
    [
      'disableUpdates false alone stays none',
      { disableUpdates: false },
      { status: 'none', updates: undefined }
    ],
    [
      'Windows DWORD and string forms for all four keys',
      {
        DisableUpdates: 1,
        UpdateChannel: 'RC',
        MinimumVersion: 'v1.4.250',
        UpdateDelayDays: '14'
      },
      {
        status: 'active',
        updates: {
          disableUpdates: true,
          updateChannel: 'rc',
          minimumVersion: '1.4.250',
          updateDelayDays: 14
        }
      }
    ],
    [
      'updateDelayDays 0 and 90 bounds are valid',
      { updateChannel: 'stable', updateDelayDays: 0 },
      { status: 'active', updates: { updateChannel: 'stable', updateDelayDays: 0 } }
    ],
    [
      'updateDelayDays max 90 is valid',
      { updateDelayDays: 90 },
      { status: 'active', updates: { updateDelayDays: 90 } }
    ],
    ['invalid disableUpdates fails closed', { disableUpdates: 'yes' }, { status: 'invalid' }],
    ['null disableUpdates fails closed', { disableUpdates: null }, { status: 'invalid' }],
    ['null updateChannel fails closed', { updateChannel: null }, { status: 'invalid' }],
    ['null minimumVersion fails closed', { minimumVersion: null }, { status: 'invalid' }],
    ['null updateDelayDays fails closed', { updateDelayDays: null }, { status: 'invalid' }],
    ['invalid updateChannel fails closed', { updateChannel: 'hourly' }, { status: 'invalid' }],
    ['empty updateChannel fails closed', { updateChannel: '' }, { status: 'invalid' }],
    ['invalid minimumVersion fails closed', { minimumVersion: 'not-a-ver' }, { status: 'invalid' }],
    ['empty minimumVersion fails closed', { minimumVersion: '' }, { status: 'invalid' }],
    ['negative updateDelayDays fails closed', { updateDelayDays: -1 }, { status: 'invalid' }],
    ['over-max updateDelayDays fails closed', { updateDelayDays: 91 }, { status: 'invalid' }],
    ['fractional updateDelayDays fails closed', { updateDelayDays: 1.5 }, { status: 'invalid' }],
    ['empty string updateDelayDays fails closed', { updateDelayDays: '' }, { status: 'invalid' }]
  ])('%s', (_label, raw, expected) => {
    const state = parseRawManagedPolicy(raw, 'linux-etc')
    expect(state.status).toBe(expected.status)
    if (state.status === 'active') {
      expect(state.policy.requireSignIn).toBe(false)
      expect(state.policy.updates).toEqual(expected.updates)
    }
  })

  it('parses update keys from Windows reg.exe DWORD and REG_SZ output', async () => {
    const stdout = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\StablyAI\\Orca',
      '    DisableUpdates    REG_DWORD    0x0',
      '    UpdateChannel    REG_SZ    stable',
      '    MinimumVersion    REG_SZ    1.4.260',
      '    UpdateDelayDays    REG_DWORD    0x1e',
      ''
    ].join('\r\n')
    const state = await readWindowsManagedPolicy(undefined, async () => ({
      code: 0,
      stdout,
      timedOut: false
    }))
    expect(state).toEqual({
      status: 'active',
      policy: {
        requireSignIn: false,
        offlineGraceHours: 72,
        updates: {
          updateChannel: 'stable',
          minimumVersion: '1.4.260',
          updateDelayDays: 30
        },
        source: 'windows-registry'
      }
    })
  })
})
