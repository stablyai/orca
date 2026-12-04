import { mkdir, mkdtemp, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

installRealWorkerThreadChildProcesses()

it('refuses a replacement at the same path, branch and Git admin directory', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-scoped-removal-')))
  const repoPath = join(scratch, 'repo')
  const path = join(scratch, 'checkout')
  const git = async (args: string[]) => {
    const result = await runProcess({ program: 'git', args, cwd: repoPath })
    expect(result.code, result.stderr).toBe(0)
  }
  try {
    await mkdir(repoPath)
    await git(['init', '-q', '-b', 'main'])
    await git([
      '-c',
      'user.name=Orca',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'seed'
    ])
    await git(['worktree', 'add', '-qb', 'feature', path])

    const repo = { id: 'owner', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 1 }
    const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [repo] }))
    const canonicalPath = (await listWorktreesStrict(repoPath))[1].path
    const target = await runtime.resolveWorktreeRemovalTarget(`path:${canonicalPath}`)
    const marker = join(path, '.git')
    // Holding the old inode prevents the filesystem from reusing it for the replacement marker.
    const original = await open(marker)
    try {
      const admin = await original.readFile('utf8')
      expect(target.checkoutGuard?.gitdir).toBeDefined()
      await git(['worktree', 'remove', '--force', path])
      await git(['worktree', 'add', '-q', path, 'feature'])
      expect(await readFile(marker, 'utf8')).toBe(admin)
      await writeFile(join(path, 'keep.txt'), 'replacement')
      await expect(runtime.removeResolvedManagedWorktree(target, { force: true })).rejects.toThrow(
        'A different checkout is now at'
      )
      expect(await readFile(join(path, 'keep.txt'), 'utf8')).toBe('replacement')
    } finally {
      await original.close()
    }
  } finally {
    await removeTree(scratch)
  }
})
