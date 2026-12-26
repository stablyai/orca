import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir, uptime } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reclaimOrphanedMaintenanceLock } from './orphaned-maintenance-lock'
import {
  hasCustomGitExecPath,
  isDefaultObjectsPath,
  isGitAutoMaintenanceDisabled,
  normalizeRepoCommonDirKey,
  parseGitConfigInt,
  parseRepackConfigGuards,
  withoutLegacyGitConfigEnv
} from './repo-pack-repack-guards'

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
})

describe('reclaimOrphanedMaintenanceLock', () => {
  it('keeps a lock taken since boot, whose owner may still be deleting packs', async () => {
    const commonDir = await mkdtemp(join(tmpdir(), 'orca-maintenance-lock-'))
    try {
      await mkdir(join(commonDir, 'objects'))
      const lock = join(commonDir, 'objects', 'maintenance.lock')
      await writeFile(lock, '')
      const justAfterBoot = Date.now() / 1000 - uptime() + 1
      await utimes(lock, justAfterBoot, justAfterBoot)
      expect(await reclaimOrphanedMaintenanceLock(commonDir)).toBe(false)
      expect((await stat(lock)).isFile()).toBe(true)
    } finally {
      await rm(commonDir, { recursive: true, force: true })
    }
  })
})
