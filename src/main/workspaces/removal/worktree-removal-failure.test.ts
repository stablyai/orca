import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { differentCheckoutAtPathError } from '../../../shared/worktree/removal/removal'
import { describeRemovalFailure } from '../../filesystem/host-tree-removal-failure'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { failureLeftByGit } from './worktree-removal-failure'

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

async function retryMessageFor(
  platform: NodeJS.Platform,
  code: string,
  syscall: string,
  path: string
): Promise<string | undefined> {
  Object.defineProperty(process, 'platform', { value: platform })
  const error = describeRemovalFailure(
    Object.assign(new Error(`${code}: ${syscall}`), { code, syscall, path })
  )
  return (await failureLeftByGit(record, error))?.message
}

describe('failureLeftByGit', () => {
  afterEach(() => hostPlatform && Object.defineProperty(process, 'platform', hostPlatform))

  it('adds the removed-folder retry guidance to every host delete failure', async () => {
    const retry = `, then retry deletion. If you removed the folder at ${worktreePath} yourself, retry deletion to finish cleanup.`
    expect(await retryMessageFor('linux', 'EACCES', 'unlink', '/w/sub/x.pyc')).toBe(
      `/w/sub/x.pyc could not be deleted: you do not have permission to change /w/sub (it may be owned by another user). Change its owner or permissions${retry}`
    )
    expect(await retryMessageFor('darwin', 'EPERM', 'unlink', '/w/locked.txt')).toBe(
      `/w/locked.txt could not be deleted; it may be locked or owned by another user. Unlock it or change its owner${retry}`
    )
    expect(await retryMessageFor('win32', 'EACCES', 'unlink', 'C:\\w\\x.pyc')).toBe(
      `C:\\w\\x.pyc could not be deleted; it may be read-only or open in another program. Close any program using it${retry}`
    )
    expect(await retryMessageFor('win32', 'EBUSY', 'rmdir', 'C:\\w\\sub')).toBe(
      `C:\\w\\sub is open in another program. Close that program${retry}`
    )
  })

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
})
