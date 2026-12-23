import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import * as git from '../../git/command-runner/git-exec-file'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimePreservedBranchCleanup } from './runtime-preserved-branch-cleanup'

installRealWorkerThreadChildProcesses()

it('keeps the replacement ref when an earlier confirmation is queued for update-ref', async () => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'orca-retained-branch-')))
  const repo = { id: 'repo', path, displayName: 'repo', badgeColor: '', addedAt: 1 }
  const worktreeId = `${repo.id}::${join(path, 'checkout')}`
  const store = partialRuntimeStore({ getRepos: () => [repo], getRepo: () => repo })
  const cleanup = new RuntimePreservedBranchCleanup(() => store)
  const execute = git.gitExecFileAsync
  const run = (args: string[]) => execute(args, { cwd: path })
  try {
    await run(['init', '-q', '-b', 'main'])
    await run([
      '-c',
      'user.name=Orca',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'seed'
    ])
    await run(['branch', 'feature'])
    const head = (await run(['rev-parse', 'feature'])).stdout.trim()
    const removed: RemoveWorktreeResult = { preservedBranch: { branchName: 'feature', head } }
    cleanup.remember(worktreeId, undefined, removed, head, undefined)
    const forceDelete = () =>
      cleanup.forceDelete(
        `id:${worktreeId}`,
        'feature',
        head,
        undefined,
        removed.preservedBranch?.cleanupId
      )
    let retirement: Promise<void> | undefined
    const pending = vi.spyOn(git, 'gitExecFileAsync').mockImplementation((args, options) => {
      if (args[0] === 'update-ref' && args.includes('-d')) {
        retirement = cleanup.suspend(worktreeId)?.drained
      }
      return execute(args, options)
    })
    try {
      await expect(forceDelete()).rejects.toThrow()
      await retirement
      expect((await run(['rev-parse', 'feature'])).stdout.trim()).toBe(head)
    } finally {
      pending.mockRestore()
    }
    cleanup.remember(worktreeId, undefined, removed, head, undefined)
    await expect(forceDelete()).resolves.toEqual({ deleted: true })
  } finally {
    await removeTree(path)
  }
})
