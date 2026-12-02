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
        'StablyAI'
      )
    ).toBe(true)
    expect(
      hasWindowsSubkey('HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\Microsoft\r\n', 'StablyAI')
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
