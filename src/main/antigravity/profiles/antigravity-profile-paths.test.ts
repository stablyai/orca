import type * as FsPromises from 'node:fs/promises'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  readFile,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AntigravityProfilePathError,
  antigravityHostPointerPath,
  antigravityProfileDir,
  assertOutsideGemini,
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

  it.runIf(process.platform === 'linux')(
    'rejects a temporary root aliased to ~/.gemini despite distinct realpath spellings',
    async () => {
      const home = await makeTemp()
      const external = join(home, '.gemini')
      const temp = join(home, '.GEMINI')
      await mkdir(external)
      if (!(await stat(temp).catch(() => null))) {
        await symlink(external, temp)
      }
      vi.mocked<(path: string) => Promise<string>>(realpath).mockResolvedValueOnce(temp)
      await expect(assertOutsideGemini(temp, home)).rejects.toThrow('must not overlap')
    }
  )

  it('rejects a casefold alias even when lookup succeeds on Linux', async () => {
    const root = await makeTemp()
    const { profileDir } = await ensureAntigravityProfileDir(root, 'acct')
    await writeAntigravityHostPointer(root, profileDir)
    vi.mocked<(path: string) => Promise<string[]>>(readdir).mockResolvedValueOnce(['Acct'])
    expect(await readAntigravityHostPointer(root)).toMatchObject({
      kind: 'invalid',
      reason: 'Aliased profile name'
    })
  })

  it('atomically writes and reads host pointer, distinguishes invalid pointers from System Default, and rejects symlinked roots', async () => {
    const root = await makeTemp()
    const userData = join(root, 'user-data')
    expect(await readAntigravityHostPointer(userData)).toEqual({ kind: 'system-default' })
    const { profileDir } = await ensureAntigravityProfileDir(userData, 'acct-1')
    const pointerPath = await writeAntigravityHostPointer(userData, profileDir)
    expect(await readAntigravityHostPointer(userData)).toEqual({
      kind: 'managed',
      accountId: 'acct-1',
      profileDir
    })
    expect(await readFile(pointerPath, 'utf8')).toBe(profileDir)
    if (process.platform !== 'win32') {
      await chmod(profileDir, 0o755)
      expect(await readAntigravityHostPointer(userData)).toMatchObject({ kind: 'invalid' })
      await chmod(profileDir, 0o700)
    }
    await expect(writeAntigravityHostPointer(userData, `${profileDir}/../acct-1`)).rejects.toThrow(
      AntigravityProfilePathError
    )
    await writeAntigravityHostPointer(userData, null)
    expect(await readAntigravityHostPointer(userData)).toEqual({ kind: 'system-default' })
    expect(await readFile(pointerPath, 'utf8')).toBe('system-default\n')
    await expect(writeAntigravityHostPointer(userData, join(root, '.gemini'))).rejects.toThrow(
      AntigravityProfilePathError
    )

    for (const forged of [
      '',
      ' ',
      '\n',
      `${profileDir} `,
      `${profileDir}/../acct-1`,
      '/etc/passwd',
      '../escape',
      `${join(userData, 'antigravity-profiles', 'acct-1')}/../acct-2`,
      join(userData, 'antigravity-profiles', 'selected-host'),
      'x'.repeat(5000)
    ]) {
      await writeFile(pointerPath, forged, 'utf8')
      expect(await readAntigravityHostPointer(userData)).toMatchObject({
        kind: 'invalid',
        reason: expect.any(String)
      })
    }

    if (process.platform !== 'win32') {
      const escapedTarget = join(root, 'escaped-profile')
      await mkdir(escapedTarget, { recursive: true })
      const swappedProfile = join(userData, 'antigravity-profiles', 'acct-swapped')
      await symlink(escapedTarget, swappedProfile)
      await writeFile(pointerPath, swappedProfile, 'utf8')
      expect(await readAntigravityHostPointer(userData)).toMatchObject({
        kind: 'invalid',
        reason: expect.any(String)
      })

      await rm(pointerPath)
      const decoy = join(root, 'decoy')
      await writeFile(decoy, profileDir)
      await symlink(decoy, pointerPath)
      expect(await readAntigravityHostPointer(userData)).toMatchObject({ kind: 'invalid' })

      const fakeData = join(root, 'fake-data')
      const externalProfiles = join(root, 'external-profiles')
      await mkdir(fakeData, { recursive: true })
      await mkdir(externalProfiles, { recursive: true })
      await symlink(externalProfiles, join(fakeData, 'antigravity-profiles'))
      await writeFile(
        antigravityHostPointerPath(fakeData),
        join(fakeData, 'antigravity-profiles', 'acct-1')
      )
      expect(await readAntigravityHostPointer(fakeData)).toMatchObject({ kind: 'invalid' })

      const linkedParent = join(root, 'linked-user-data')
      await symlink(userData, linkedParent)
      expect(await readAntigravityHostPointer(linkedParent)).toMatchObject({ kind: 'invalid' })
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
