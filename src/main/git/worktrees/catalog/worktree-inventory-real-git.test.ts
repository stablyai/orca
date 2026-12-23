import { execFile } from 'node:child_process'
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from './worktree-listing'

installRealWorkerThreadChildProcesses()

it('includes locked preparations and missing checkouts without pruning or unlocking them', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-inventory-')))
  const repo = join(root, 'repo')
  const git = async (...args: string[]) =>
    (await promisify(execFile)('git', args, { cwd: root })).stdout
  try {
    await git('init', '-q', repo)
    await git(
      '-C',
      repo,
      '-c',
      'user.name=Inventory',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '--no-gpg-sign',
      '-qm',
      'seed'
    )
    const worktree = (...args: string[]) => git('-C', repo, 'worktree', ...args)
    const preparing = join(root, 'preparing')
    const missing = join(root, 'missing')
    const reason = 'orca-create-preparation:v1:123:inventory'
    await worktree('add', '--detach', preparing)
    await worktree('lock', '--reason', reason, preparing)
    await worktree('add', '--detach', missing)
    await removeTree(missing)

    const before = await worktree('list', '--porcelain')
    const inventory = await listWorktreesStrict(repo, { includeCreatePreparations: true })
    expect(inventory.find((row) => basename(row.path) === 'preparing')).toMatchObject({
      locked: true,
      lockReason: reason
    })
    expect(inventory.find((row) => basename(row.path) === 'missing')?.prunable).toBe(true)
    expect(await worktree('list', '--porcelain')).toBe(before)

    const visible = await listWorktreesStrict(repo)
    expect(visible.some((row) => basename(row.path) === 'preparing')).toBe(false)
  } finally {
    await removeTree(root)
  }
})
