import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, expect, it } from 'vitest'

import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'

import { windowsGitWorktreeVerdict } from './wsl-move-windows-git-worktrees'

const execFileAsync = promisify(execFile)

let scratchDir = ''

afterEach(async () => {
  await removeTree(scratchDir)
})

it('reads a missing records folder as none only while the common directory can be listed', async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-wsl-move-git-')))
  const repoPath = join(scratchDir, 'repo')
  await execFileAsync('git', [
    'init',
    '-q',
    '--separate-git-dir',
    join(scratchDir, 'git'),
    repoPath
  ])
  // A relative link keeps the read local on every platform.
  await writeFile(join(repoPath, '.git'), 'gitdir: ../git\n')

  expect(await windowsGitWorktreeVerdict(repoPath, 'Ubuntu')).toBe('ok')

  // A Git folder that no longer answers may hold records the host's prune would delete.
  await rename(join(scratchDir, 'git'), join(scratchDir, 'gone'))
  await expect(windowsGitWorktreeVerdict(repoPath, 'Ubuntu')).rejects.toMatchObject({
    code: 'ENOENT'
  })
})
