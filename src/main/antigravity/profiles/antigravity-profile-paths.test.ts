import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AntigravityProfilePathError,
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
  it('validates account IDs and rejects traversal or relative roots', () => {
    expect(isValidAntigravityAccountId('acct_1-ok')).toBe(true)
    for (const bad of ['', '.', '..', '../escape', 'a/b', 'a\\b', 'id:1', 'has space']) {
      expect(isValidAntigravityAccountId(bad)).toBe(false)
      expect(() => antigravityProfileDir('/tmp/user-data', bad)).toThrow(
        AntigravityProfilePathError
      )
    }
    expect(() => antigravityProfileDir('relative/data', 'acct1')).toThrow(
      AntigravityProfilePathError
    )
  })

  it('creates 0700 profile dirs, rejects symlinks and ~/.gemini overlap', async () => {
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
    if (process.platform !== 'win32') {
      const outside = join(root, 'outside')
      await symlink(outside, join(userData, 'antigravity-profiles', 'acct-sym'))
      await expect(ensureAntigravityProfileDir(userData, 'acct-sym', { userHome })).rejects.toThrow(
        AntigravityProfilePathError
      )
    }
  })

  it('atomically writes and reads host pointer and rejects invalid targets', async () => {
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
    if (process.platform !== 'win32') {
      await rm(pointerPath)
      const decoy = join(root, 'decoy')
      await writeFile(decoy, 'x')
      await symlink(decoy, pointerPath)
      await expect(readAntigravityHostPointer(userData)).rejects.toThrow(
        AntigravityProfilePathError
      )
    }
  })
})
