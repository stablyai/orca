// Deleting a branch the workspace is no longer on must never drop commits that live only there.
import { execFile } from 'node:child_process'
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { removeUnusedCreatedBranch } from './unused-created-branch-removal'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let repoPath = ''

async function git(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: repoPath })
  return stdout.trim()
}

beforeEach(async () => {
  repoPath = await realpath(await mkdtemp(join(tmpdir(), 'orca-created-branch-')))
  await git('init', '-q', '-b', 'main')
  await git('config', 'user.email', 'removal@example.invalid')
  await git('config', 'user.name', 'Created Branch')
  await git('commit', '-q', '--allow-empty', '-m', 'seed')
  await git('branch', 'team/start')
  await git('config', 'branch.team/start.base', 'main')
})

afterEach(() => removeTree(repoPath))

function removeStart(): Promise<void> {
  return removeUnusedCreatedBranch({
    repoPath,
    worktree: { path: join(repoPath, 'gone'), branch: 'refs/heads/fix' },
    createdBranch: 'team/start',
    deleteBranch: true,
    gitOptions: {}
  })
}

it('deletes the starting branch once it holds nothing of its own', async () => {
  await git('commit', '-q', '--allow-empty', '-m', 'main moves on')
  await removeStart()
  expect(await git('branch', '--list', 'team/start')).toBe('')
})

it('keeps a starting branch with commits found nowhere else', async () => {
  const tree = await git('commit-tree', '-p', 'main', '-m', 'only here', 'HEAD^{tree}')
  await git('update-ref', 'refs/heads/team/start', tree)
  await removeStart()
  expect(await git('rev-parse', 'team/start')).toBe(tree)
})

it.each(['origin', 'team/origin'])('keeps a starting branch pushed to %s', async (remote) => {
  await git('update-ref', `refs/remotes/${remote}/team/start`, 'main')
  await removeStart()
  expect(await git('branch', '--list', 'team/start')).toBe('team/start')
})
