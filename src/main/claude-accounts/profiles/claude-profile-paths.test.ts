import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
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
    linkSync: vi.fn(fs.linkSync),
    lstatSync: vi.fn(fs.lstatSync),
    mkdirSync: vi.fn(fs.mkdirSync),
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

  it('enforces cleanupVersion, missing-home recreation, races, and lock/held/symlink safety', () => {
    const [dir, userHome] = [root(), root()]
    const profile = describeClaudeProfile(dir, 'a', local)
    const [marker, lockP] = [
      claudeProfileMarkerPath(profile),
      `${claudeProfileMarkerPath(profile)}.lock`
    ]
    const prep = () => prepareClaudeProfileDirectory(dir, profile, userHome)
    const rdJ = () => JSON.parse(readFileSync(marker, 'utf8'))
    const wrJ = (v: unknown) => writeFileSync(marker, `${JSON.stringify(v)}\n`)
    const rmH = () => rmSync(profile.home, { recursive: true, force: true })
    const meta = (p: ReturnType<typeof prep>) => [
      p.firstSetup,
      p.cleanupVersion,
      p.eligibleForCleanup
    ]
    const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
    const unv = { version: 1, accountId: 'a', runtime: 'host' }
    const v2 = { ...unv, cleanupVersion: 2 }
    const fresh = prep()
    fresh.markSetUp()
    eq([meta(fresh), rdJ().cleanupVersion], [[true, null, false], CLAUDE_PROFILE_CLEANUP_VERSION])
    vi.mocked(readFileSync).mockClear()
    vi.mocked(lstatSync).mockClear()
    for (let i = 0; i < 10; i++) {
      prep()()
    }
    const mReads = vi.mocked(readFileSync).mock.calls.filter(([p]) => p === marker).length
    const isMH = (c: unknown[]) => c[0] === marker || c[0] === profile.home
    eq([mReads, vi.mocked(lstatSync).mock.calls.filter(isMH).length], [10, 30])
    for (const seed of [unv, { ...unv, cleanupVersion: 1 }]) {
      wrJ(seed)
      rmH()
      const rec = prep()
      rec.markSetUp()
      eq(
        [meta(rec), existsSync(profile.home), rdJ().cleanupVersion],
        [[true, null, false], true, 1]
      )
    }
    wrJ(unv)
    const eligible = prep()
    wrJ(v2)
    eligible.markSetUp(1)
    eq([meta(eligible), rdJ()], [[false, null, true], v2])
    rmH()
    const recreated = prep()
    recreated.markSetUp()
    eq([meta(recreated), rdJ()], [[true, 2, false], v2])
    wrJ(unv)
    const enotsup = prep()
    vi.mocked(linkSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
    })
    expect(() => enotsup.markSetUp(1)).toThrow('unsupported')
    eq(rdJ(), unv)
    const lockCheck = prep()
    writeFileSync(lockP, 'sentinel-file')
    utimesSync(lockP, 0, 0)
    expect(() => lockCheck.markSetUp(2)).toThrow('locked')
    eq(readFileSync(lockP, 'utf8'), 'sentinel-file')
    rmSync(lockP)
    mkdirSync(lockP)
    writeFileSync(join(lockP, 'keep'), 'sentinel-dir')
    utimesSync(lockP, 0, 0)
    expect(() => lockCheck.markSetUp(2)).toThrow('locked')
    eq(readFileSync(join(lockP, 'keep'), 'utf8'), 'sentinel-dir')
    rmSync(lockP, { recursive: true })
    const realRen = vi.mocked(renameSync).getMockImplementation()!
    vi.mocked(renameSync).mockImplementationOnce((a, b) => {
      rmSync(lockP, { recursive: true })
      mkdirSync(lockP)
      return realRen(a, b)
    })
    lockCheck.markSetUp(2)
    eq(existsSync(lockP), true)
    rmSync(lockP, { recursive: true })
    rmSync(marker, { force: true })
    writeFileSync(`${marker}.held`, `${JSON.stringify(v2)}\n`)
    const heldPrep = prep()
    heldPrep.markSetUp(1)
    eq([heldPrep.cleanupVersion, rdJ(), existsSync(`${marker}.held`)], [2, v2, false])
    const injectV2 = () =>
      vi.mocked(renameSync).mockImplementationOnce((a, b) => (wrJ(v2), realRen(a, b)))
    wrJ(unv)
    rmH()
    injectV2()
    prep()()
    eq(rdJ(), v2)
    wrJ(unv)
    const raced = prep()
    injectV2()
    raced.markSetUp(1)
    eq(rdJ(), v2)
    const prepared = prep()
    rmH()
    mkdirSync(profile.home, { recursive: true })
    expect(() => prepared.markSetUp(1)).toThrow('identity changed')
    rmH()
    const outside = root()
    const realMk = vi.mocked(mkdirSync).getMockImplementation()!
    vi.mocked(mkdirSync).mockImplementationOnce((p, o) => {
      symlinkSync(outside, profile.home, 'junction')
      return realMk(p, o)
    })
    expect(() => prep()).toThrow('link')
    rmH()
    for (const bad of [0, -1, 1.5, '1', null]) {
      wrJ({ ...v2, cleanupVersion: bad })
      expect(() => prep()).toThrow('cleanup version invalid')
    }
  })
})
