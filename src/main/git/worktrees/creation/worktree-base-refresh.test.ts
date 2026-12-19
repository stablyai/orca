import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { fastForwardCheckedOutLocalBaseBranch } from '../../../../shared/worktree/base-refs/local-base-branch-fast-forward'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { localBaseBranchGit } from './worktree-base-refresh'

it.skipIf(process.platform === 'win32')(
  'fast-forwards a reftable base branch in a linked checkout with a newline in its path',
  async ({ onTestFinished, skip }) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-base-refresh-'))
    onTestFinished(() => removeTempDirs([root]))
    const repoPath = join(root, 'repo')
    try {
      await gitExecFileAsync(['init', '-q', '--ref-format=reftable', '-b', 'main', repoPath], {
        cwd: root
      })
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 129) {
        skip('Git does not support reftable')
        return
      }
      throw error
    }
    const git = (args: string[], cwd = repoPath) => gitExecFileAsync(args, { cwd })
    await git(['config', 'user.name', 'Test User'])
    await git(['config', 'user.email', 'test@example.com'])
    await git(['config', 'commit.gpgsign', 'false'])
    await git(['config', 'core.hooksPath', join(root, 'no-hooks')])
    await git(['commit', '-qm', 'base', '--allow-empty'])
    await git(['checkout', '-qb', 'upstream'])
    await git(['commit', '-qm', 'remote update', '--allow-empty'])
    const remoteTrackingRef = 'refs/remotes/origin/main'
    await git(['update-ref', remoteTrackingRef, 'HEAD'])
    const { stdout: remoteHead } = await git(['rev-parse', 'HEAD'])
    const owner = join(root, 'base\ncheckout')
    await git(['worktree', 'add', '-q', owner, 'main'])

    await fastForwardCheckedOutLocalBaseBranch(localBaseBranchGit({}), {
      repoPath,
      fullRef: 'refs/heads/main',
      remoteTrackingRef
    })

    expect((await git(['rev-parse', 'HEAD'], owner)).stdout).toBe(remoteHead)
  }
)
