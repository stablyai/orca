// Real Git: the registered-root guard against ancestor repositories behind empty mount directories.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { WorktreeCatalogUnavailableError } from '../../../shared/worktree/catalog/worktree-catalog-availability'
import { listRegisteredWorktreeCatalog } from './worktree-catalog-scan-availability'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratch = ''

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execFileAsync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd }
  )
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-catalog-root-')))
})

afterEach(async () => {
  await removeTree(scratch)
})

it('rejects an ancestor repository whose only rows under the empty mount are unproven', async () => {
  const outer = join(scratch, 'outer')
  const mount = join(outer, 'mount')
  await mkdir(outer)
  await git(outer, 'init', '-qb', 'main')
  await git(outer, 'commit', '--allow-empty', '-qm', 'seed')
  // Locked rows skip Git's existence check; unlocked missing rows are reported prunable.
  await git(outer, 'worktree', 'add', '-q', '--lock', '-b', 'locked', join(mount, 'locked'))
  await git(outer, 'worktree', 'add', '-q', '-b', 'stale', join(mount, 'stale'))
  await removeTree(mount)
  await mkdir(mount)

  await expect(listRegisteredWorktreeCatalog(mount)).rejects.toBeInstanceOf(
    WorktreeCatalogUnavailableError
  )
})
