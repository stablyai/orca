import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { resolveLocalGitUsername } from '../../../git/repositories/git-username'
import { resolveCreateBranchName } from './runtime-worktree-create-git'

it.each(['custom', 'git-username'] as const)(
  'preserves a Git-valid dotted directory in a branch with a %s prefix',
  async (branchPrefix) => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-worktree-branch-prefix-'))
    const git = (args: string[]) => gitExecFileAsync(args, { cwd })
    try {
      await git(['init', '-q'])
      await git(['config', '--local', 'github.user', 'team.'])
      const { stdout } = await git(['check-ref-format', '--branch', 'team./next'])
      expect(stdout.trim()).toBe('team./next')

      const username = branchPrefix === 'git-username' ? await resolveLocalGitUsername(cwd) : null
      const branchName = await resolveCreateBranchName(
        cwd,
        undefined,
        'next',
        { branchPrefix, branchPrefixCustom: 'team./' },
        username
      )
      expect(branchName).toBe('team./next')
    } finally {
      await removeTree(cwd)
    }
  }
)
