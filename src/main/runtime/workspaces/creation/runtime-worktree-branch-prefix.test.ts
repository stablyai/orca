import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { resolveLocalGitUsername } from '../../../git/repositories/git-username'
import { resolveCreateBranchName } from './runtime-worktree-create-git'

it.runIf(process.platform !== 'win32')(
  'keeps the trailing dot of a configured Git username in a generated branch prefix',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-worktree-branch-prefix-'))
    const git = (args: string[]) => gitExecFileAsync(args, { cwd })
    try {
      await git(['init', '-q'])
      await git(['config', '--local', 'github.user', 'team.'])
      const username = await resolveLocalGitUsername(cwd)
      const branchName = await resolveCreateBranchName(
        cwd,
        undefined,
        'next',
        { branchPrefix: 'git-username' },
        username
      )
      expect(branchName).toBe('team./next')
    } finally {
      await removeTree(cwd)
    }
  }
)
