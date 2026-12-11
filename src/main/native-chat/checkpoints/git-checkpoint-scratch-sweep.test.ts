import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  sweepStaleCheckpointScratch,
  trackActiveCheckpointScratchToken
} from './git-checkpoint-scratch-sweep'

const ELEVEN_MINUTES_MS = 11 * 60_000
const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function createGitCommonDir(): Promise<string> {
  const gitCommonDir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-sweep-'))
  tempDirs.push(gitCommonDir)
  await mkdir(path.join(gitCommonDir, 'objects'))
  return gitCommonDir
}

describe('sweepStaleCheckpointScratch', () => {
  it('removes orphaned scratch files once they age past ten minutes and never touches index.lock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const gitCommonDir = await createGitCommonDir()
    const captureLock = path.join(
      gitCommonDir,
      'orca-checkpoint-index-11111111-1111-4111-8111-111111111111.lock'
    )
    const restoreIndex = path.join(
      gitCommonDir,
      'orca-restore-index-22222222-2222-4222-8222-222222222222'
    )
    const privateObjdir = path.join(gitCommonDir, 'objects', 'tmp_objdir-orca-checkpoint-abc123')
    const userIndexLock = path.join(gitCommonDir, 'index.lock')
    await writeFile(captureLock, '')
    await writeFile(restoreIndex, '')
    await mkdir(privateObjdir)
    await writeFile(path.join(privateObjdir, 'pack'), 'x')
    await writeFile(userIndexLock, '')

    await sweepStaleCheckpointScratch(gitCommonDir)
    expect([captureLock, restoreIndex, privateObjdir].map(existsSync)).toEqual([true, true, true])

    vi.setSystemTime(Date.now() + ELEVEN_MINUTES_MS)
    await sweepStaleCheckpointScratch(gitCommonDir)
    expect([captureLock, restoreIndex, privateObjdir, userIndexLock].map(existsSync)).toEqual([
      false,
      false,
      false,
      true
    ])
  })

  it('keeps aged files whose token is still active in this process', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const gitCommonDir = await createGitCommonDir()
    const token = '44444444-4444-4444-8444-444444444444'
    const liveIndex = path.join(gitCommonDir, `orca-checkpoint-index-${token}`)
    await writeFile(liveIndex, '')
    const releaseToken = trackActiveCheckpointScratchToken(token)

    vi.setSystemTime(Date.now() + ELEVEN_MINUTES_MS)
    await sweepStaleCheckpointScratch(gitCommonDir)
    releaseToken()

    expect(existsSync(liveIndex)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'leaves symlinks with scratch names and their targets in place',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const gitCommonDir = await createGitCommonDir()
      const outsideDir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-sweep-outside-'))
      tempDirs.push(outsideDir)
      const outsideFile = path.join(outsideDir, 'keep.txt')
      await writeFile(outsideFile, 'keep')
      const fileLink = path.join(
        gitCommonDir,
        'orca-checkpoint-index-33333333-3333-4333-8333-333333333333.lock'
      )
      const dirLink = path.join(gitCommonDir, 'objects', 'tmp_objdir-orca-checkpoint-link')
      await symlink(outsideFile, fileLink)
      await symlink(outsideDir, dirLink)

      vi.setSystemTime(Date.now() + ELEVEN_MINUTES_MS)
      await sweepStaleCheckpointScratch(gitCommonDir)

      expect([fileLink, dirLink, outsideFile].map(existsSync)).toEqual([true, true, true])
    }
  )
})
