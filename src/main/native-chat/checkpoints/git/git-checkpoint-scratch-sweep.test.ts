import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { privateObjdirsInUse, sweepStaleCheckpointScratch } from './git-checkpoint-scratch-sweep'

const ELEVEN_MINUTES_MS = 11 * 60_000
const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  privateObjdirsInUse.clear()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function createGitCommonDir(): Promise<string> {
  const gitCommonDir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-sweep-'))
  tempDirs.push(gitCommonDir)
  return gitCommonDir
}

describe('sweepStaleCheckpointScratch', () => {
  it('removes orphaned scratch locks once they age past ten minutes and keeps bare indexes and index.lock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const gitCommonDir = await createGitCommonDir()
    const captureLock = path.join(
      gitCommonDir,
      'orca-checkpoint-index-11111111-1111-4111-8111-111111111111.lock'
    )
    const bareCaptureIndex = path.join(
      gitCommonDir,
      'orca-checkpoint-index-22222222-2222-4222-8222-222222222222'
    )
    const userIndexLock = path.join(gitCommonDir, 'index.lock')
    await writeFile(captureLock, '')
    await writeFile(bareCaptureIndex, '')
    await writeFile(userIndexLock, '')

    await sweepStaleCheckpointScratch(gitCommonDir)
    expect(existsSync(captureLock)).toBe(true)

    vi.setSystemTime(Date.now() + ELEVEN_MINUTES_MS)
    await sweepStaleCheckpointScratch(gitCommonDir)
    expect([captureLock, bareCaptureIndex, userIndexLock].map(existsSync)).toEqual([
      false,
      true,
      true
    ])
  })

  it('removes stale objects/tmp_objdir-orca-checkpoint-* dirs past ten minutes while keeping in-use, fresh, incoming, and symlink entries', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const gitCommonDir = await createGitCommonDir()
    const objectsDir = path.join(gitCommonDir, 'objects')
    const stalePrivate = path.join(objectsDir, 'tmp_objdir-orca-checkpoint-abc123')
    const inUsePrivate = path.join(objectsDir, 'tmp_objdir-orca-checkpoint-inuse1')
    const nestedPack = path.join(stalePrivate, 'ab', 'cdef0123')
    const gitIncoming = path.join(objectsDir, 'tmp_objdir-incoming-xyz789')
    const externalTarget = await createGitCommonDir()
    const externalFile = path.join(externalTarget, 'keep.txt')
    const symlinkPrivate = path.join(objectsDir, 'tmp_objdir-orca-checkpoint-symlink')

    await mkdir(path.dirname(nestedPack), { recursive: true })
    await writeFile(nestedPack, 'blob')
    await mkdir(inUsePrivate)
    privateObjdirsInUse.add('tmp_objdir-orca-checkpoint-inuse1')
    await mkdir(gitIncoming, { recursive: true })
    await writeFile(externalFile, 'important')
    await symlink(externalTarget, symlinkPrivate, process.platform === 'win32' ? 'junction' : 'dir')

    // Too young: nothing in objects/ is removed.
    await sweepStaleCheckpointScratch(gitCommonDir)
    expect(existsSync(stalePrivate)).toBe(true)

    // Advance past 10 minutes and add a brand-new private objdir that must survive.
    vi.setSystemTime(Date.now() + ELEVEN_MINUTES_MS)
    const freshPrivate = path.join(objectsDir, 'tmp_objdir-orca-checkpoint-fresh')
    await mkdir(freshPrivate, { recursive: true })
    // Set mtime to the mocked current time so the OS clock matches Date.now().
    const nowDate = new Date(Date.now())
    await utimes(freshPrivate, nowDate, nowDate)

    await sweepStaleCheckpointScratch(gitCommonDir)

    expect(existsSync(stalePrivate)).toBe(false)
    expect(existsSync(inUsePrivate)).toBe(true)
    expect(existsSync(freshPrivate)).toBe(true)
    expect(existsSync(gitIncoming)).toBe(true)
    expect(existsSync(symlinkPrivate)).toBe(true)
    expect(existsSync(externalFile)).toBe(true)
  })
})
