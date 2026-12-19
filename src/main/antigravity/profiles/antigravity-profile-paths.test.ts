import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AntigravityProfilePathError,
  antigravityHostPointerPath,
  antigravityProfileDir,
  ensureAntigravityProfileDir,
  isValidAntigravityAccountId,
  readAntigravityHostPointer,
  writeAntigravityHostPointer
} from './antigravity-profile-paths'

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
    // Even without an explicit userHome option, overlapping the OS home's ~/.gemini is refused before any mkdir.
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

  it('atomically writes and reads host pointer, returns null on forged/escaped regular pointers, and rejects symlinked roots', async () => {
    const root = await makeTemp()
    const userData = join(root, 'user-data')
    expect(await readAntigravityHostPointer(userData)).toBeNull()
    const { profileDir } = await ensureAntigravityProfileDir(userData, 'acct-1')
    const pointerPath = await writeAntigravityHostPointer(userData, profileDir)
    expect(await readAntigravityHostPointer(userData)).toBe(profileDir)
    expect(await readFile(pointerPath, 'utf8')).toBe(profileDir)
    await writeAntigravityHostPointer(userData, null)
    expect(await readAntigravityHostPointer(userData)).toBeNull()
    expect(await readFile(pointerPath, 'utf8')).toBe('')
    await expect(writeAntigravityHostPointer(userData, join(root, '.gemini'))).rejects.toThrow(
      AntigravityProfilePathError
    )

    // Forged regular pointer payloads (outside path, traversal, reserved name, oversize) must return null.
    for (const forged of [
      '/etc/passwd',
      '../escape',
      `${join(userData, 'antigravity-profiles', 'acct-1')}/../acct-2`,
      join(userData, 'antigravity-profiles', 'selected-host'),
      'x'.repeat(5000)
    ]) {
      await writeFile(pointerPath, forged, 'utf8')
      expect(await readAntigravityHostPointer(userData)).toBeNull()
    }

    if (process.platform !== 'win32') {
      // Profile replaced by a symlink returns null on read.
      const escapedTarget = join(root, 'escaped-profile')
      await mkdir(escapedTarget, { recursive: true })
      const swappedProfile = join(userData, 'antigravity-profiles', 'acct-swapped')
      await symlink(escapedTarget, swappedProfile)
      await writeFile(pointerPath, swappedProfile, 'utf8')
      expect(await readAntigravityHostPointer(userData)).toBeNull()

      // Symlinked pointer file throws.
      await rm(pointerPath)
      const decoy = join(root, 'decoy')
      await writeFile(decoy, profileDir)
      await symlink(decoy, pointerPath)
      await expect(readAntigravityHostPointer(userData)).rejects.toThrow(
        AntigravityProfilePathError
      )

      // Symlinked profiles root throws.
      const fakeData = join(root, 'fake-data')
      const externalProfiles = join(root, 'external-profiles')
      await mkdir(fakeData, { recursive: true })
      await mkdir(externalProfiles, { recursive: true })
      await symlink(externalProfiles, join(fakeData, 'antigravity-profiles'))
      await writeFile(
        antigravityHostPointerPath(fakeData),
        join(fakeData, 'antigravity-profiles', 'acct-1')
      )
      await expect(readAntigravityHostPointer(fakeData)).rejects.toThrow(
        AntigravityProfilePathError
      )

      // Symlinked userData parent throws.
      const linkedParent = join(root, 'linked-user-data')
      await symlink(userData, linkedParent)
      await expect(readAntigravityHostPointer(linkedParent)).rejects.toThrow(
        AntigravityProfilePathError
      )
    }
  })

  it('rejects ~/.gemini root overlap on System Default writes and reads, and ignores deleted profiles', async () => {
    const root = await makeTemp()
    const userHome = join(root, 'home')
    const extGemini = join(userHome, '.gemini')
    await mkdir(extGemini, { recursive: true })

    // Writing System Default (null) when userDataDir is inside ~/.gemini must fail BEFORE creating antigravity-profiles or selected-host.
    await expect(writeAntigravityHostPointer(extGemini, null, { userHome })).rejects.toThrow(
      AntigravityProfilePathError
    )
    await expect(lstat(join(extGemini, 'antigravity-profiles'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await expect(writeAntigravityHostPointer(join(homedir(), '.gemini'), null)).rejects.toThrow(
      AntigravityProfilePathError
    )

    // A regular pointer placed inside ~/.gemini naming a direct child must be rejected on read.
    const fakeExtProfile = join(extGemini, 'antigravity-profiles', 'acct-ext')
    await mkdir(join(fakeExtProfile, 'antigravity-cli'), { recursive: true })
    await writeFile(antigravityHostPointerPath(extGemini), fakeExtProfile, 'utf8')
    expect(await readAntigravityHostPointer(extGemini, { userHome })).toBeNull()

    // Deleting either antigravity-cli or the profile dir makes read return null (no stale pointers).
    const userData = join(root, 'user-data')
    const { profileDir, appDataDir } = await ensureAntigravityProfileDir(userData, 'acct-del', {
      userHome
    })
    await writeAntigravityHostPointer(userData, profileDir, { userHome })
    expect(await readAntigravityHostPointer(userData, { userHome })).toBe(profileDir)
    await rm(appDataDir, { recursive: true, force: true })
    expect(await readAntigravityHostPointer(userData, { userHome })).toBeNull()
    await rm(profileDir, { recursive: true, force: true })
    expect(await readAntigravityHostPointer(userData, { userHome })).toBeNull()

    // Retargeting ~/.gemini at a previously selected profile rejects both writes and reads.
    if (process.platform !== 'win32') {
      const { profileDir: retargeted } = await ensureAntigravityProfileDir(userData, 'acct-live', {
        userHome
      })
      await writeAntigravityHostPointer(userData, retargeted, { userHome })
      expect(await readAntigravityHostPointer(userData, { userHome })).toBe(retargeted)
      await rm(extGemini, { recursive: true, force: true })
      await symlink(retargeted, extGemini)
      await expect(writeAntigravityHostPointer(userData, retargeted, { userHome })).rejects.toThrow(
        AntigravityProfilePathError
      )
      expect(await readAntigravityHostPointer(userData, { userHome })).toBeNull()

      // Dangling ~/.gemini symlink pointing at a still-missing profiles root must fail closed before root creation.
      const freshData = join(root, 'fresh-data')
      const freshRoot = join(freshData, 'antigravity-profiles')
      await rm(extGemini, { force: true })
      await symlink(freshRoot, extGemini)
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
