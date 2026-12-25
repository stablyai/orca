import { mkdir, mkdtemp, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getBlame } from './git-blame-read'

installRealWorkerThreadChildProcesses()

it('blames the HEAD path of a staged rename after its source directory is removed', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'orca-git-blame-rename-'))
  const git = (args: string[]) => gitExecFileAsync(args, { cwd: repo })
  try {
    await git(['init', '-q'])
    await mkdir(join(repo, 'old'))
    await mkdir(join(repo, 'new'))
    await writeFile(join(repo, 'old', 'file.ts'), 'export const value = 1\n')
    await git(['add', '--', 'old/file.ts'])
    await git([
      '-c',
      'user.name=Original Author',
      '-c',
      'user.email=author@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=.git/hooks',
      'commit',
      '-qm',
      'Add original file'
    ])
    await git(['mv', '--', 'old/file.ts', 'new/file.ts'])
    await rmdir(join(repo, 'old'))

    expect(await getBlame(repo, 'old/file.ts')).toMatchObject({
      kind: 'ready',
      headText: 'export const value = 1\n',
      commits: [{ author: 'Original Author' }]
    })
  } finally {
    await removeTree(repo)
  }
})
