import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { gitExecFileAsync } from '../git-exec-file'
import { spawnedExecFile } from './worker-exec-file'

const describePosix = process.platform === 'win32' ? describe.skip : describe

describePosix('buffered git killed by a signal', () => {
  let repoDir: string
  const killArgs = ['-c', 'alias.killself=!kill -9 $PPID', 'killself']

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), 'orca-git-capture-signal-'))
    execFileSync('git', ['init', '-q'], { cwd: repoDir, stdio: 'ignore' })
  })

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true })
  })

  it('names the signal in the termination capture error', async () => {
    // The alias makes real git terminate itself with empty stderr.
    await expect(
      gitExecFileAsync(killArgs, { cwd: repoDir, terminationBarrier: true })
    ).rejects.toMatchObject({
      code: null,
      signal: 'SIGKILL',
      message: expect.stringContaining('git exited with SIGKILL')
    })
  })

  it('names the signal in the spawned capture error', async () => {
    const error = await new Promise<Error>((resolve) => {
      spawnedExecFile(
        'git',
        { cwd: repoDir, encoding: 'utf8', maxBuffer: 1024 * 1024 },
        (captureError) => resolve(captureError ?? new Error('expected a failure')),
        () => spawn('git', killArgs, { cwd: repoDir, stdio: ['ignore', 'pipe', 'pipe'] })
      )
    })
    expect(error).toMatchObject({
      code: null,
      signal: 'SIGKILL',
      message: expect.stringContaining('git exited with SIGKILL')
    })
  })
})
