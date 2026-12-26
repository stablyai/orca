import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { differentCheckoutAtPathError } from '../../../shared/worktree/removal/removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { failureLeftByGit } from './worktree-removal-failure'
import { assertUnregisteredCheckoutMarkerAbsent } from './worktree-removal-leftover'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const worktreePath = join(tmpdir(), 'orca-missing-worktree-removal-failure')
const record = {
  worktreeId: 'repo::wt',
  repoId: 'repo',
  repoPath: join(tmpdir(), 'orca-missing-repo'),
  worktreePath,
  branch: 'feature',
  head: '',
  deleteBranch: false,
  force: false,
  requestedAt: 0
}

async function git(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd })
}

describe('failureLeftByGit', () => {
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it('keeps unregistered markerless leftovers tracked while dropping replacement checkouts', async () => {
    const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-failure-leftover-')))
    try {
      const [repoPath, otherRepoPath, wtPath] = ['repo', 'other', 'wt'].map((n) => join(scratch, n))
      for (const dir of [repoPath, otherRepoPath]) {
        await mkdir(dir, { recursive: true })
        await git(['init', '-q'], dir)
        await git(
          [
            '-c',
            'user.email=t@example.invalid',
            '-c',
            'user.name=Test',
            'commit',
            '--allow-empty',
            '-qm',
            'seed'
          ],
          dir
        )
      }
      await git(['worktree', 'add', '-q', wtPath, '-b', 'feature'], repoPath)
      await git(['worktree', 'remove', '--force', wtPath], repoPath)
      await mkdir(wtPath, { recursive: true })
      await writeFile(join(wtPath, 'busy.tmp'), 'leftover\n')

      const leftoverRecord = { ...record, repoPath, worktreePath: wtPath }
      const msg = `Could not finish deleting ${wtPath} because files remain.`
      expect((await failureLeftByGit(leftoverRecord, new Error(msg)))?.message).toBe(msg)

      const refusal = differentCheckoutAtPathError(wtPath)
      expect(await failureLeftByGit(leftoverRecord, refusal)).toBeUndefined()
      const trashRecord = {
        ...leftoverRecord,
        trashPath: join(scratch, '.orca-trash-11111111-2222-4333-8444-555555555555')
      }
      expect((await failureLeftByGit(trashRecord, refusal))?.message).toContain(
        'A different checkout is now at'
      )

      await writeFile(
        join(wtPath, '.git'),
        `gitdir: ${join(repoPath, '.git', 'worktrees', 'wt')}\n`
      )
      expect(await failureLeftByGit(leftoverRecord, new Error('failed'))).toBeUndefined()
      await rm(wtPath, { recursive: true, force: true })
      await git(['worktree', 'add', '-q', wtPath, '-b', 'other-branch'], otherRepoPath)
      expect(await failureLeftByGit(leftoverRecord, new Error('failed'))).toBeUndefined()
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  it.runIf(process.platform === 'win32')(
    'names the blocking Windows process when an emptied worktree folder fails rmdir with EBUSY',
    async () => {
      const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-leftover-ebusy-')))
      const wtPath = join(scratch, 'wt')
      await mkdir(wtPath, { recursive: true })
      const holder = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d'], {
        cwd: wtPath,
        windowsHide: true
      })
      try {
        await once(holder.stdout, 'data')
        await expect(
          assertUnregisteredCheckoutMarkerAbsent({
            worktreePath: wtPath,
            gitdir: join(scratch, 'repo', '.git', 'worktrees', 'wt')
          })
        ).rejects.toMatchObject({
          code: 'EBUSY',
          message: expect.stringContaining(`cmd.exe (pid ${holder.pid})`)
        })
      } finally {
        const exited = once(holder, 'exit')
        holder.kill()
        await exited
        await rm(scratch, { recursive: true, force: true })
      }
    }
  )
})
