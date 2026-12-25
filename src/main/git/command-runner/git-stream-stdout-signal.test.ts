import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setActiveSink, type TracerSink } from '../../observability/tracer'
import { gitStreamStdout } from './git-stream-stdout'

const describePosix = process.platform === 'win32' ? describe.skip : describe

describePosix('gitStreamStdout when git is killed by a signal', () => {
  let repoDir: string
  const records: unknown[] = []
  const sink: TracerSink = {
    push(record) {
      records.push(record)
    },
    flush() {},
    close() {}
  }

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), 'orca-git-stream-signal-'))
    execFileSync('git', ['init', '-q'], { cwd: repoDir, stdio: 'ignore' })
  })

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true })
  })

  beforeEach(() => {
    records.length = 0
    setActiveSink(sink)
  })

  afterEach(() => {
    setActiveSink(null)
  })

  it('keeps the signal on the error and the git.exec span cause', async () => {
    // A signal-killed git streams an empty stderr; the alias makes real git terminate itself.
    await expect(
      gitStreamStdout(['-c', 'alias.killself=!kill -9 $PPID', 'killself'], {
        cwd: repoDir,
        onStdout: () => {}
      })
    ).rejects.toMatchObject({
      code: null,
      signal: 'SIGKILL',
      message: expect.stringContaining('git exited with SIGKILL:')
    })
    expect(records).toMatchObject([
      { exit: { _tag: 'Failure', cause: 'Git command failed (signal SIGKILL)' } }
    ])
  })
})
