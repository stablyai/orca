import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  installWslMappedDriveChecks,
  type WslMappedDriveChecks
} from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import {
  rememberWslMappedDriveFailure,
  rememberWslMappedDriveRead
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { lastKnownWslMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import * as wslMappedDriveVerification from '../../../wsl/filesystem/wsl-mapped-drive-verification'
import {
  buildGeometricMaintenanceArgs,
  hasCustomGitExecPath,
  hasRepoAlternates,
  isDefaultObjectsPath,
  isGitAutoMaintenanceDisabled,
  normalizeRepoCommonDirKey,
  parseGitConfigInt,
  parseRepackConfigGuards,
  supportsGeometricMaintenance,
  withoutLegacyGitConfigEnv
} from './repo-pack-repack-guards'
import { isMappedDriveClassificationVerified } from './repo-pack-repack-store'

describe('supportsGeometricMaintenance', () => {
  it('gates geometric maintenance strictly at stable Git 2.56.0+', () => {
    expect(supportsGeometricMaintenance('git version 2.41.0')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.53.0')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.55.1')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.56')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.56.0-rc0')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.56.10-rc1')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.56.0.GIT')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.56.GIT')).toBe(false)
    expect(supportsGeometricMaintenance('git version 2.56.0')).toBe(true)
    expect(supportsGeometricMaintenance('git version 2.56.1.windows.1')).toBe(true)
    expect(supportsGeometricMaintenance('git version 2.56.1.vfs.0.0')).toBe(true)
    expect(supportsGeometricMaintenance('git version 2.56.0 (Apple Git-160)')).toBe(true)
    expect(supportsGeometricMaintenance('git version 2.98.0')).toBe(true)
    expect(supportsGeometricMaintenance('git version 3.0.0')).toBe(true)
    expect(supportsGeometricMaintenance('unexpected output')).toBe(false)
  })
})

describe('parseGitConfigInt', () => {
  it('parses decimal, hex, octal, and unit-suffixed integers like Git', () => {
    expect(parseGitConfigInt('0x0')).toBe(0)
    expect(parseGitConfigInt('-0x1')).toBe(-1)
    expect(parseGitConfigInt('00')).toBe(0)
    expect(parseGitConfigInt('0x1')).toBe(1)
    expect(parseGitConfigInt('2k')).toBe(2048)
    expect(parseGitConfigInt('not-a-number')).toBeNull()
  })
})

describe('parseRepackConfigGuards', () => {
  it('uses last-value-wins semantics and Git boolean/integer rules on -z config output', () => {
    expect(
      parseRepackConfigGuards(
        [
          'gc.autopacklimit\n0',
          'gc.autopacklimit\n50',
          'extensions.preciousobjects\ntrue',
          'core.multipackindex\nfalse',
          'remote.origin.promisor\ntrue',
          ''
        ].join('\0')
      )
    ).toEqual({
      optedOut: false,
      preciousObjects: true,
      hasRepackFilter: false,
      multiPackIndexEnabled: false,
      isPartialClone: true
    })

    expect(
      parseRepackConfigGuards(
        [
          'gc.autopacklimit\n50',
          'gc.autopacklimit\n0x0',
          'gc.repackfilter\nblob:none',
          'extensions.preciousobjects',
          'core.multipackindex\nfalse',
          'core.multipackindex\n0x1',
          ''
        ].join('\0')
      )
    ).toEqual({
      optedOut: true,
      preciousObjects: true,
      hasRepackFilter: true,
      multiPackIndexEnabled: true,
      isPartialClone: false
    })

    // maintenance.geometric-repack.auto=-1 means always run; 0 disables it; enabled=false opts out.
    expect(
      parseRepackConfigGuards(['maintenance.geometric-repack.auto\n-1', ''].join('\0'))
    ).toEqual({
      optedOut: false,
      preciousObjects: false,
      hasRepackFilter: false,
      multiPackIndexEnabled: true,
      isPartialClone: false
    })
    expect(
      parseRepackConfigGuards(['maintenance.geometric-repack.enabled\nfalse', ''].join('\0'))
    ).toEqual({
      optedOut: true,
      preciousObjects: false,
      hasRepackFilter: false,
      multiPackIndexEnabled: true,
      isPartialClone: false
    })
    expect(
      parseRepackConfigGuards(['maintenance.geometric-repack.auto\n0x0', ''].join('\0'))
    ).toEqual({
      optedOut: true,
      preciousObjects: false,
      hasRepackFilter: false,
      multiPackIndexEnabled: true,
      isPartialClone: false
    })
    expect(
      parseRepackConfigGuards(
        ['maintenance.auto\n00', 'core.multipackindex\n', 'extensions.preciousobjects\n0', ''].join(
          '\0'
        )
      )
    ).toEqual({
      optedOut: true,
      preciousObjects: false,
      hasRepackFilter: false,
      multiPackIndexEnabled: false,
      isPartialClone: false
    })
  })
})

describe('buildGeometricMaintenanceArgs', () => {
  it('uses git maintenance run --task=geometric-repack with non-expiring, offline-safe, non-bitmap config', () => {
    const args = buildGeometricMaintenanceArgs(true)
    expect(args).toContain('core.multiPackIndex=true')
    expect(buildGeometricMaintenanceArgs(false)).toContain('core.multiPackIndex=false')
    expect(args).toContain('gc.cruftPacks=true')
    expect(args).toContain('gc.pruneExpire=never')
    expect(args).toContain('repack.updateServerInfo=false')
    expect(args).toContain('repack.writeBitmaps=false')
    expect(args).toContain('pack.writeBitmaps=false')
    expect(args).toContain('repack.packKeptObjects=false')
    expect(args).toContain('pack.threads=1')
    expect(args).toContain('repack.cruftThreads=1')
    expect(args.slice(-5)).toEqual([
      'maintenance',
      'run',
      '--task=geometric-repack',
      '--no-detach',
      '--quiet'
    ])
  })
})

describe('isGitAutoMaintenanceDisabled & withoutLegacyGitConfigEnv', () => {
  it('treats empty maintenance.auto as false and strips legacy GIT_CONFIG case-insensitively', () => {
    expect(isGitAutoMaintenanceDisabled('maintenance.auto\n\0')).toBe(true)
    expect(isGitAutoMaintenanceDisabled('maintenance.auto \n')).toBe(true)
    expect(isGitAutoMaintenanceDisabled('maintenance.auto\0')).toBe(false)
    expect(isGitAutoMaintenanceDisabled('gc.auto\n-0x1\0')).toBe(true)
    const stripped = withoutLegacyGitConfigEnv({
      GIT_CONFIG: '/dev/null',
      git_config: '/tmp/other',
      GIT_CONFIG_GLOBAL: '/tmp/global'
    })
    expect(stripped).toEqual({ GIT_CONFIG_GLOBAL: '/tmp/global' })
    expect(hasCustomGitExecPath({ GIT_EXEC_PATH: '/opt/git' })).toBe(true)
    expect(hasCustomGitExecPath({ PATH: '/usr/bin' })).toBe(false)
    expect(isDefaultObjectsPath('/repo/.git', '/repo/.git/objects')).toBe(true)
    expect(isDefaultObjectsPath('/repo/.git', '/other/objects')).toBe(false)
    expect(isDefaultObjectsPath('C:\\repo\\.git', 'c:/repo/.git/objects/')).toBe(true)
    expect(
      isDefaultObjectsPath(
        '\\\\wsl.localhost\\Ubuntu\\home\\a\\repo\\.git',
        '\\\\wsl.localhost\\ubuntu\\home\\a\\repo\\.git\\objects'
      )
    ).toBe(true)
    expect(
      isDefaultObjectsPath(
        '\\\\wsl.localhost\\Ubuntu\\home\\a\\repo\\.git',
        '\\\\wsl.localhost\\Ubuntu\\home\\a\\REPO\\.git\\objects'
      )
    ).toBe(false)
    expect(normalizeRepoCommonDirKey('C:/Repo/.git/')).toBe(
      normalizeRepoCommonDirKey('c:\\repo\\.git')
    )
  })

  it('treats only column-0 # as a comment in objects/info/alternates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-alt-guard-'))
    try {
      mkdirSync(join(dir, 'objects', 'info'), { recursive: true })
      const altPath = join(dir, 'objects', 'info', 'alternates')
      writeFileSync(altPath, '# comment only\n\n')
      expect(await hasRepoAlternates(dir)).toBe(false)
      writeFileSync(altPath, ' #leading-space-is-a-path\n')
      expect(await hasRepoAlternates(dir)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('samples clock after async mapped-drive re-verification so delayed fresh reads succeed and failed lookups defer', async () => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const wslSpy = vi
      .spyOn(wslMappedDriveVerification, 'noWslForMappedDrives')
      .mockReturnValue(false)
    const noopChecks: WslMappedDriveChecks = {
      recheckInBackground: () => {},
      confirmWslLetter: async () => {},
      recheckWslLetterInBackground: () => {},
      reverify: async () => {},
      refreshForUserAct: async () => {}
    }
    lastKnownWslMappedDrives.delete('L')
    let clock = 10_000
    let mode: 'read' | 'failed' = 'read'
    installWslMappedDriveChecks({
      ...noopChecks,
      reverify: async () => {
        // Simulate an async classifier finishing later than function entry.
        clock += 50
        if (mode === 'read') {
          rememberWslMappedDriveRead('L', 'L:\\', clock)
        } else {
          rememberWslMappedDriveFailure('L', clock)
        }
      }
    })
    try {
      expect(await isMappedDriveClassificationVerified('L:\\repo', () => clock)).toBe(true)
      mode = 'failed'
      expect(await isMappedDriveClassificationVerified('L:\\repo', () => clock)).toBe(false)
    } finally {
      lastKnownWslMappedDrives.delete('L')
      installWslMappedDriveChecks(noopChecks)
      wslSpy.mockRestore()
      platformSpy.mockRestore()
    }
  })
})
