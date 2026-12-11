import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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

  it('keeps aged files whose token is still active in this process', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const gitCommonDir = await createGitCommonDir()
    const token = '44444444-4444-4444-8444-444444444444'
    const liveLock = path.join(gitCommonDir, `orca-checkpoint-index-${token}.lock`)
    await writeFile(liveLock, '')
    const releaseToken = trackActiveCheckpointScratchToken(token)

    vi.setSystemTime(Date.now() + ELEVEN_MINUTES_MS)
    await sweepStaleCheckpointScratch(gitCommonDir)
    releaseToken()

    expect(existsSync(liveLock)).toBe(true)
  })
})
