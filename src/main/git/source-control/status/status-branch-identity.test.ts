import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { collectMultiRepoWorkspaceStatus } from '../../../runtime/workspaces/source-control/multi-repo-status-aggregator'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getHistory } from '../history'
import { getStatus } from './status-read'

it('distinguishes a branch named (detached) from detached HEAD at the same commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-status-branch-'))
  const main = join(root, 'main')
  const linked = join(root, 'linked')
  const git = (...args: string[]) => gitExecFileAsync(args, { cwd: root })
  const readBranches = async (cwd: string) => {
    const status = await getStatus(cwd, { includeLineStats: false })
    const { repositories } = await collectMultiRepoWorkspaceStatus({ workspaceRoot: root })
    const member = repositories.find((repository) => repository.displayName === basename(cwd))
    return [status.branch, member?.branch]
  }
  try {
    await git('init', '--quiet', main)
    await git('-C', main, 'symbolic-ref', 'HEAD', 'refs/heads/(detached)')
    const { stdout: tree } = await git('-C', main, 'write-tree')
    const identity = ['-c', 'user.name=Orca Test', '-c', 'user.email=orca@example.test']
    const commitTree = ['commit-tree', tree.trim(), '-m', 'Fixture']
    const { stdout: commit } = await git('-C', main, ...identity, ...commitTree)
    await git('-C', main, 'update-ref', 'HEAD', commit.trim())
    expect(await readBranches(main)).toEqual(['refs/heads/(detached)', '(detached)'])

    const readRef = (before: number) => getHistory(main, { currentRefBefore: before })
    const ref = { id: 'refs/heads/(detached)', category: 'branches', revision: commit.trim() }
    expect(await readRef(Date.now() + 10_000)).toMatchObject({ currentRef: ref, items: [] })
    await expect(readRef(Date.now() - 1)).rejects.toThrow()

    await git('-C', main, 'checkout', '--quiet', '--detach')
    expect(await readBranches(main)).toEqual([undefined, null])
    expect((await readRef(Date.now() + 10_000)).currentRef?.category).not.toBe('branches')

    await git('-C', main, 'worktree', 'add', '--quiet', linked, '(detached)')
    expect(await readBranches(linked)).toEqual(['refs/heads/(detached)', '(detached)'])
    expect(await readBranches(main)).toEqual([undefined, null])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
