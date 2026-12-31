import type * as FsPromises from 'node:fs/promises'
import { lstat, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AntigravityProfilePathError,
  antigravityHostPointerPath,
  antigravityProfileDir,
  ensureAntigravityProfileDir,
  isValidAntigravityAccountId,
  readAntigravityHostPointer,
  writeAntigravityHostPointer
} from './antigravity-profile-paths'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    realpath: vi.fn(fs.realpath),
    readdir: vi.fn(fs.readdir)
  }
})

const dirs: string[] = []
const makeTemp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-profile-paths-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-paths', () => {
  it('validates account IDs, rejects reserved selected-host name, traversal, and relative roots', () => {
    expect(isValidAntigravityAccountId('acct_1-ok')).toBe(true)
    for (const bad of [
      '',
      '.',
      '..',
      '../escape',
      'a/b',
      'a\\b',
      'id:1',
      'CON',
      'lpt1',
      'has space',
      'selected-host',
      'SELECTED-HOST',
      'Selected-Host'
    ]) {
      expect(isValidAntigravityAccountId(bad)).toBe(false)
      expect(() => antigravityProfileDir('/tmp/user-data', bad)).toThrow(
        AntigravityProfilePathError
      )
    }
    expect(() => antigravityProfileDir('relative/data', 'acct1')).toThrow(
      AntigravityProfilePathError
    )
  })

  it('creates 0700 profile dirs, rejects symlinks and ~/.gemini overlap even when userHome is omitted', async () => {
    const root = await makeTemp()
    const userData = join(root, 'user-data')
    const userHome = join(root, 'home')
    const { profileDir, appDataDir } = await ensureAntigravityProfileDir(userData, 'acct-1', {
      userHome
    })
    expect(profileDir).toBe(join(userData, 'antigravity-profiles', 'acct-1'))
    expect(appDataDir).toBe(join(profileDir, 'antigravity-cli'))
    if (process.platform !== 'win32') {
      expect((await stat(profileDir)).mode & 0o777).toBe(0o700)
      expect((await stat(appDataDir)).mode & 0o777).toBe(0o700)
    }
    await expect(
      ensureAntigravityProfileDir(join(userHome, '.gemini'), 'acct-1', { userHome })
    ).rejects.toThrow(AntigravityProfilePathError)

    await expect(ensureAntigravityProfileDir(join(homedir(), '.gemini'), 'acct-1')).rejects.toThrow(
      AntigravityProfilePathError
    )
    if (process.platform !== 'win32') {
      const outside = join(root, 'outside')
      await symlink(outside, join(userData, 'antigravity-profiles', 'acct-sym'))
      await expect(ensureAntigravityProfileDir(userData, 'acct-sym', { userHome })).rejects.toThrow(
        AntigravityProfilePathError
      )
    }
  })

  it('rejects ~/.gemini root overlap on System Default writes and reads, and rejects deleted profiles', async () => {
    const root = await makeTemp()
    const userHome = join(root, 'home')
    const extGemini = join(userHome, '.gemini')
    await mkdir(extGemini, { recursive: true })

    await expect(writeAntigravityHostPointer(extGemini, null, { userHome })).rejects.toThrow(
      AntigravityProfilePathError
    )
    await expect(lstat(join(extGemini, 'antigravity-profiles'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await expect(writeAntigravityHostPointer(join(homedir(), '.gemini'), null)).rejects.toThrow(
      AntigravityProfilePathError
    )

    const fakeExtProfile = join(extGemini, 'antigravity-profiles', 'acct-ext')
    await mkdir(join(fakeExtProfile, 'antigravity-cli'), { recursive: true })
    await writeFile(antigravityHostPointerPath(extGemini), fakeExtProfile, 'utf8')
    expect(await readAntigravityHostPointer(extGemini, { userHome })).toMatchObject({
      kind: 'invalid',
      reason: expect.any(String)
    })

    const userData = join(root, 'user-data')
    const { profileDir, appDataDir } = await ensureAntigravityProfileDir(userData, 'acct-del', {
      userHome
    })
    await writeAntigravityHostPointer(userData, profileDir, { userHome })
    expect(await readAntigravityHostPointer(userData, { userHome })).toEqual({
      kind: 'managed',
      accountId: 'acct-del',
      profileDir
    })
    await rm(appDataDir, { recursive: true, force: true })
    expect(await readAntigravityHostPointer(userData, { userHome })).toMatchObject({
      kind: 'invalid',
      reason: expect.any(String)
    })
    await rm(profileDir, { recursive: true, force: true })
    expect(await readAntigravityHostPointer(userData, { userHome })).toMatchObject({
      kind: 'invalid',
      reason: expect.any(String)
    })

    if (process.platform !== 'win32') {
      const { profileDir: retargeted } = await ensureAntigravityProfileDir(userData, 'acct-live', {
        userHome
      })
      await writeAntigravityHostPointer(userData, retargeted, { userHome })
      expect(await readAntigravityHostPointer(userData, { userHome })).toMatchObject({
        kind: 'managed',
        profileDir: retargeted
      })
      await rm(extGemini, { recursive: true, force: true })
      await symlink(retargeted, extGemini)
      await expect(writeAntigravityHostPointer(userData, retargeted, { userHome })).rejects.toThrow(
        AntigravityProfilePathError
      )
      expect(await readAntigravityHostPointer(userData, { userHome })).toMatchObject({
        kind: 'invalid',
        reason: expect.any(String)
      })

      const freshData = join(root, 'fresh-data')
      const freshRoot = join(freshData, 'antigravity-profiles')
      await rm(extGemini, { force: true })
      await symlink(freshRoot, extGemini)
      expect(await readAntigravityHostPointer(freshData, { userHome })).toMatchObject({
        kind: 'invalid'
      })
      await expect(writeAntigravityHostPointer(freshData, null, { userHome })).rejects.toThrow(
        AntigravityProfilePathError
      )
      await expect(ensureAntigravityProfileDir(freshData, 'acct-1', { userHome })).rejects.toThrow(
        AntigravityProfilePathError
      )
      await expect(lstat(freshRoot)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(lstat(antigravityHostPointerPath(freshData))).rejects.toMatchObject({
        code: 'ENOENT'
      })
    }
  })
})
