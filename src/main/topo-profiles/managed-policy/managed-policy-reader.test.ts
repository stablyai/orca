import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\\Topo',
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
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\\Topo\r\n    RequireSignIn    REG_SZ    \r\n'
      )
    ).toEqual({ RequireSignIn: '' })

    expect(
      hasWindowsSubkey(
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\r\n',
        'Topoductor',
        'HKLM\\SOFTWARE\\Policies'
      )
    ).toBe(true)
    expect(
      hasWindowsSubkey(
        'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\n',
        'Topoductor',
        'HKLM\\SOFTWARE\\Policies'
      )
    ).toBe(false)
    // Indented value lines and non-HKLM lines must never mimic a subkey even if their value ends with \Topoductor.
    expect(
      hasWindowsSubkey(
        [
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies',
          '    VendorPath    REG_SZ    C:\\ProgramData\\Topoductor',
          'HKEY_CURRENT_USER\\SOFTWARE\\Policies\\Topoductor',
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Other\\Topoductor'
        ].join('\r\n'),
        'Topoductor',
        'HKLM\\SOFTWARE\\Policies'
      )
    ).toBe(false)
    expect(
      hasWindowsSubkey('    VendorPath    REG_SZ    C:\\ProgramData\\Topoductor\r\n', 'Topoductor')
    ).toBe(false)
    expect(
      hasWindowsSubkey('HKLM\\SOFTWARE\\Policies\\Topoductor    REG_SZ    value\r\n', 'Topoductor')
    ).toBe(false)
  })

  it('orders machine-level macOS managed prefs first and rejects path-traversal usernames', () => {
    expect(getMacOsManagedPreferencesPaths('alice')).toEqual([
      '/Library/Managed Preferences/com.brandonhsz.topo.plist',
      '/Library/Managed Preferences/alice/com.brandonhsz.topo.plist'
    ])
    expect(getMacOsManagedPreferencesPaths('../root')).toEqual([
      '/Library/Managed Preferences/com.brandonhsz.topo.plist'
    ])
  })
})

describe('readLinuxManagedPolicyFromPath', () => {
  it.skipIf(process.platform === 'win32')(
    'returns none when file is absent and fails closed on symlinks or group-writable files',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'topo-mdm-test-'))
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
      const dir = await mkdtemp(join(tmpdir(), 'topo-mdm-test-'))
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

  it('returns none when HKLM\\SOFTWARE\\Policies has no Topoductor subkey', async () => {
    const result = await readWindowsManagedPolicy(undefined, async (key) =>
      key === 'HKLM\\SOFTWARE\\Policies'
        ? ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\n')
        : fail()
    )
    expect(result).toEqual({ status: 'none' })
  })

  it('fails closed when Topoductor\\Topo subkey exists but querying it fails (restricted ACL)', async () => {
    const result = await readWindowsManagedPolicy(undefined, async (key) => {
      if (key === 'HKLM\\SOFTWARE\\Policies') {
        return ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\r\n')
      }
      if (key === 'HKLM\\SOFTWARE\\Policies\\Topoductor') {
        return ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\\Topo\r\n')
      }
      return fail()
    })
    expect(result.status).toBe('invalid')
  })

  it('fails closed when Topoductor\\Topo key exists with no values', async () => {
    const result = await readWindowsManagedPolicy(undefined, async () =>
      ok('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\\Topo\r\n')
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
      expect(path).toBe('SOFTWARE\\Policies\\Topoductor\\Topo')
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
            stdout: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\r\n',
            timedOut: false
          }
        }
        if (key === 'HKLM\\SOFTWARE\\Policies\\Topoductor') {
          return {
            code: 0,
            stdout: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\\Other\r\n',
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
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Topoductor\\Topo\r\n    RequireSignIn    REG_DWORD    0x1\r\n',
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
  it('ignores TOPO_MANAGED_POLICY_JSON in packaged builds', async () => {
    const result = await loadManagedPolicy({
      platform: 'freebsd',
      packaged: true,
      env: { TOPO_MANAGED_POLICY_JSON: JSON.stringify({ requireSignIn: true }) }
    })
    expect(result).toEqual({ status: 'none' })
  })

  it('accepts TOPO_MANAGED_POLICY_JSON in unpackaged dev builds', async () => {
    const result = await loadManagedPolicy({
      platform: 'freebsd',
      packaged: false,
      env: { TOPO_MANAGED_POLICY_JSON: JSON.stringify({ allowedOrgIds: ['org_acme'] }) }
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
