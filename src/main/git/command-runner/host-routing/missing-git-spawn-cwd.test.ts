import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isMissingCommandBinaryError } from '../process-capture/exec-error'
import { runUnlessGitCwdKnownMissing } from './missing-git-spawn-cwd'

const execFileAsync = promisify(execFile)

async function deletedFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'orca-missing-git-cwd-'))
  await rm(folder, { recursive: true, force: true })
  return folder
}

describe('runUnlessGitCwdKnownMissing', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('names a deleted repository folder instead of reporting spawn git ENOENT', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const cwd = await deletedFolder()
    const run = vi.fn(() => execFileAsync('git', ['--version'], { cwd }))

    const spawnFailure = await runUnlessGitCwdKnownMissing({ cwd }, run).catch((e: unknown) => e)
    const knownMissing = await runUnlessGitCwdKnownMissing({ cwd }, run).catch((e: unknown) => e)

    for (const error of [spawnFailure, knownMissing]) {
      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({
        message: `Repository folder not found: ${cwd}`,
        code: 'ENOENT'
      })
      expect(isMissingCommandBinaryError(error)).toBe(true)
    }
    expect(run).toHaveBeenCalledTimes(1)
  })
})
