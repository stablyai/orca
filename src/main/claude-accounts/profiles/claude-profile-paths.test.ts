import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>()
  return {
    ...fs,
    lstatSync: vi.fn(fs.lstatSync),
    readFileSync: vi.fn(fs.readFileSync),
    renameSync: vi.fn(fs.renameSync),
    unlinkSync: vi.fn(fs.unlinkSync)
  }
})
import {
  CLAUDE_PROFILE_CLEANUP_VERSION,
  claudeProfileMarkerPath,
  describeClaudeProfile,
  prepareClaudeProfileDirectory,
  readUserClaudeConfigDir,
  readUserClaudeConfigDirAsSet
} from './claude-profile-paths'

const caseInsensitive = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-case-probe-'))
  try {
    mkdirSync(join(dir, 'probe'))
    return existsSync(join(dir, 'PROBE'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})()
const roots: string[] = []
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-profile-paths-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const fn of [lstatSync, readFileSync, renameSync, unlinkSync]) {
    vi.mocked(fn).mockClear()
  }
  vi.mocked(renameSync).mockReset()
  vi.mocked(unlinkSync).mockReset()
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})
const local = { runtime: 'host', executionHostId: 'local' } as const

describe('Claude profile namespace', () => {
  it.skipIf(process.platform === 'win32')(
    'accepts a WSL casing alias while retaining the original marker and rejecting other owners',
    () => {
      const dir = root()
      const userHome = root()
      const profile = describeClaudeProfile(dir, 'a', {
        ...local,
        runtime: 'wsl',
        distro: 'Ubuntu'
      })
      prepareClaudeProfileDirectory(dir, profile, userHome)()
      const marker = join(dir, 'claude-profiles/a/profile.json')
      const original = readFileSync(marker, 'utf8')
      prepareClaudeProfileDirectory(
        dir,
        { ...profile, target: { ...profile.target, runtime: 'wsl', distro: 'ubuntu' } },
        userHome
      )()
      expect(readFileSync(marker, 'utf8')).toBe(original)
      for (const distro of ['Debian', 'Ubuntu-24.04']) {
        expect(() =>
          prepareClaudeProfileDirectory(
            dir,
            { ...profile, target: { ...local, runtime: 'wsl', distro } },
            userHome
          )
        ).toThrow('another account or target')
      }
      writeFileSync(
        marker,
        JSON.stringify({ version: 1, accountId: 'b', runtime: 'wsl', distro: 'ubuntu' })
      )
      expect(() => prepareClaudeProfileDirectory(dir, profile, userHome)).toThrow(
        'another account or target'
      )
    }
  )

  // A WSL profile's data root is a POSIX path; a Windows temp dir cannot be one.

  it('refuses a profile whose marker names another account or target, creating nothing', () => {
    const dir = root()
    const userHome = root()
    mkdirSync(join(dir, 'claude-profiles/a'), { recursive: true })
    const marker = join(dir, 'claude-profiles/a/profile.json')
    for (const other of [
      { version: 1, accountId: 'b', runtime: 'host' },
      { version: 1, accountId: 'a', runtime: 'wsl', distro: 'Ubuntu' }
    ]) {
      writeFileSync(marker, JSON.stringify(other))
      expect(() =>
        prepareClaudeProfileDirectory(dir, describeClaudeProfile(dir, 'a', local), userHome)
      ).toThrow('another account')
      expect(readFileSync(marker, 'utf8')).toBe(JSON.stringify(other))
      expect(existsSync(join(dir, 'claude-profiles/a/home'))).toBe(false)
    }
    writeFileSync(marker, '{')
    expect(() =>
      prepareClaudeProfileDirectory(dir, describeClaudeProfile(dir, 'a', local), userHome)
    ).toThrow('unreadable')
    expect(existsSync(join(dir, 'claude-profiles/a/home'))).toBe(false)
    expect(readFileSync(marker, 'utf8')).toBe('{')
  })
  it('does not recreate a home if its completion marker cannot be invalidated', () => {
    const dir = root()
    const userHome = root()
    const profile = describeClaudeProfile(dir, 'a', local)
    prepareClaudeProfileDirectory(dir, profile, userHome)()
    const marker = join(dir, 'claude-profiles/a/profile.json')
    const original = readFileSync(marker, 'utf8')
    rmSync(profile.home, { recursive: true })
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('io'), { code: 'EIO' })
    })
    expect(() => prepareClaudeProfileDirectory(dir, profile, userHome)).toThrow()
    expect(existsSync(profile.home)).toBe(false)
    expect(readFileSync(marker, 'utf8')).toBe(original)
  })

  it('rejects a linked account parent before creating a profile outside the namespace', () => {
    const dir = root()
    mkdirSync(join(dir, 'claude-profiles'))
    const outside = root()
    symlinkSync(outside, join(dir, 'claude-profiles/a'), 'junction')
    expect(() =>
      prepareClaudeProfileDirectory(dir, describeClaudeProfile(dir, 'a', local), root())
    ).toThrow('link')
  })
  it('refuses a data root inside the default Claude home', () => {
    const userHome = root()
    const dataRoot = join(userHome, '.claude', 'orca')
    expect(() =>
      prepareClaudeProfileDirectory(dataRoot, describeClaudeProfile(dataRoot, 'a', local), userHome)
    ).toThrow('separate directories')
    expect(existsSync(join(userHome, '.claude'))).toBe(false)
  })
  it.runIf(caseInsensitive)('refuses a case-only alias of the default home', () => {
    const userHome = root()
    mkdirSync(join(userHome, '.claude'))
    const dataRoot = join(userHome, '.CLAUDE', 'orca')
    expect(() =>
      prepareClaudeProfileDirectory(dataRoot, describeClaudeProfile(dataRoot, 'a', local), userHome)
    ).toThrow('separate directories')
  })

  it('handles Windows case-insensitive CLAUDE_CONFIG_DIR env keys and injected path casing', () => {
    expect(
      readUserClaudeConfigDirAsSet(
        {
          claude_config_dir: 'c:\\Users\\Alice\\orca\\claude-profiles\\a\\home',
          ORCA_CLAUDE_INJECTED_CONFIG_DIR: 'C:\\Users\\Alice\\orca\\claude-profiles\\a\\home',
          orca_claude_user_config_dir: 'C:\\Users\\Alice\\.claude-custom'
        },
        'win32'
      )
    ).toBe('C:\\Users\\Alice\\.claude-custom')
    expect(readUserClaudeConfigDir({ claude_config_dir: 'C:\\Users\\Alice\\.work' }, 'win32')).toBe(
      'C:\\Users\\Alice\\.work'
    )
  })

  it('preserves higher cleanupVersion across missing-home recreation and concurrent updates and rejects malformed values', () => {
    const dir = root()
    const userHome = root()
    const profile = describeClaudeProfile(dir, 'a', local)
    const marker = claudeProfileMarkerPath(profile)

    const fresh = prepareClaudeProfileDirectory(dir, profile, userHome)
    expect({
      firstSetup: fresh.firstSetup,
      cleanupVersion: fresh.cleanupVersion,
      eligibleForCleanup: fresh.eligibleForCleanup
    }).toEqual({ firstSetup: true, cleanupVersion: null, eligibleForCleanup: false })
    fresh.markSetUp()
    expect(JSON.parse(readFileSync(marker, 'utf8')).cleanupVersion).toBe(
      CLAUDE_PROFILE_CLEANUP_VERSION
    )

    // Unversioned existing profile is eligible; concurrent v2 publication is never downgraded.
    writeFileSync(marker, `${JSON.stringify({ version: 1, accountId: 'a', runtime: 'host' })}\n`)
    const eligible = prepareClaudeProfileDirectory(dir, profile, userHome)
    expect({
      firstSetup: eligible.firstSetup,
      cleanupVersion: eligible.cleanupVersion,
      eligibleForCleanup: eligible.eligibleForCleanup
    }).toEqual({ firstSetup: false, cleanupVersion: null, eligibleForCleanup: true })
    const future = { version: 1, accountId: 'a', runtime: 'host', cleanupVersion: 2 }
    writeFileSync(marker, `${JSON.stringify(future)}\n`)
    eligible.markSetUp(1)
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(future)

    // Missing home with higher cleanupVersion must NOT unlink or downgrade the marker.
    rmSync(profile.home, { recursive: true, force: true })
    const recreated = prepareClaudeProfileDirectory(dir, profile, userHome)
    expect({
      firstSetup: recreated.firstSetup,
      cleanupVersion: recreated.cleanupVersion,
      eligibleForCleanup: recreated.eligibleForCleanup
    }).toEqual({ firstSetup: true, cleanupVersion: 2, eligibleForCleanup: false })
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(future)
    recreated.markSetUp()
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(future)

    // Swapping profile.home before markSetUp refuses to stamp the replaced directory.
    writeFileSync(marker, `${JSON.stringify({ version: 1, accountId: 'a', runtime: 'host' })}\n`)
    const prepared = prepareClaudeProfileDirectory(dir, profile, userHome)
    rmSync(profile.home, { recursive: true, force: true })
    mkdirSync(profile.home, { recursive: true })
    expect(() => prepared.markSetUp(1)).toThrow('identity changed')

    for (const bad of [0, -1, 1.5, '1', null]) {
      writeFileSync(marker, `${JSON.stringify({ ...future, cleanupVersion: bad })}\n`)
      expect(() => prepareClaudeProfileDirectory(dir, profile, userHome)).toThrow(
        'cleanup version invalid'
      )
    }
  })

  it('uses single-read completed setup and preserves v2 across mid-recreation and mid-publish races', () => {
    const [dir, userHome] = [root(), root()]
    const profile = describeClaudeProfile(dir, 'a', local)
    const marker = claudeProfileMarkerPath(profile)
    const v2 = { version: 1, accountId: 'a', runtime: 'host', cleanupVersion: 2 }
    prepareClaudeProfileDirectory(dir, profile, userHome)()

    // Existing completed home performs exactly 1 marker read and 3 marker/home lstats per setup.
    vi.mocked(readFileSync).mockClear()
    vi.mocked(lstatSync).mockClear()
    for (let i = 0; i < 10; i++) {
      prepareClaudeProfileDirectory(dir, profile, userHome)()
    }
    const mReads = vi.mocked(readFileSync).mock.calls.filter(([p]) => p === marker).length
    const mhStats = vi
      .mocked(lstatSync)
      .mock.calls.filter(([p]) => p === marker || p === profile.home).length
    expect({ mReads, mhStats }).toEqual({ mReads: 10, mhStats: 30 })

    // Installing v2 immediately before missing-home rename or unlink never loses v2.
    const realRename = vi.mocked(renameSync).getMockImplementation()!
    rmSync(profile.home, { recursive: true, force: true })
    vi.mocked(renameSync).mockImplementationOnce((from, to) => {
      writeFileSync(marker, `${JSON.stringify(v2)}\n`)
      return realRename(from, to)
    })
    prepareClaudeProfileDirectory(dir, profile, userHome)()
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(v2)

    // Installing v2 right before sync markSetUp(1) rename over an unversioned marker preserves v2.
    writeFileSync(marker, `${JSON.stringify({ version: 1, accountId: 'a', runtime: 'host' })}\n`)
    const prepared = prepareClaudeProfileDirectory(dir, profile, userHome)
    vi.mocked(renameSync).mockImplementationOnce((from, to) => {
      writeFileSync(marker, `${JSON.stringify(v2)}\n`)
      return realRename(from, to)
    })
    prepared.markSetUp(1)
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(v2)
  })
})
