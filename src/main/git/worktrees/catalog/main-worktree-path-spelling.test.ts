// Real Git: the main row must keep the registered spelling, which keys the main worktree id and its tabs.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { getErrorCode } from '../worktree-operation-options'
import { listWorktreesStrict } from './worktree-listing'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''

async function git(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd })
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-main-worktree-spelling-')))
})

afterEach(async () => {
  await removeTree(scratchDir)
})

// Windows ids already compare paths case-folded, so only POSIX spellings mint a new id.
it.skipIf(process.platform === 'win32')(
  'keeps the registered spelling after a parent folder is renamed by case only',
  async () => {
    const onDiskPath = join(scratchDir, 'Projects', 'repo')
    await mkdir(onDiskPath, { recursive: true })
    await git(['init', '-q', '-b', 'main'], onDiskPath)
    await git(
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'seed'
      ],
      onDiskPath
    )
    // Case-insensitive volumes (macOS) already resolve `projects` here; elsewhere a link stands in.
    await symlink('Projects', join(scratchDir, 'projects')).catch((error: unknown) => {
      if (getErrorCode(error) !== 'EEXIST') {
        throw error
      }
    })
    const registeredPath = join(scratchDir, 'projects', 'repo')

    const main = (await listWorktreesStrict(registeredPath)).find(
      (worktree) => worktree.isMainWorktree
    )

    expect(main?.path).toBe(registeredPath)
  }
)
