import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, it } from 'vitest'
import { collectMultiRepoWorkspaceStatus } from '../../../runtime/workspaces/source-control/multi-repo-status-aggregator'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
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

    await git('-C', main, 'checkout', '--quiet', '--detach')
    expect(await readBranches(main)).toEqual([undefined, null])

    await git('-C', main, 'worktree', 'add', '--quiet', linked, '(detached)')
    expect(await readBranches(linked)).toEqual(['refs/heads/(detached)', '(detached)'])
    expect(await readBranches(main)).toEqual([undefined, null])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  ['U+3000', '\u3000'],
  ['U+00A0', '\u00a0']
])(
  'preserves a trailing %s space in branch and upstream names from real Git',
  async (_label, suffix) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-status-branch-space-'))
    const main = join(root, 'main')
    const git = (...args: string[]) => gitExecFileAsync(args, { cwd: root })
    const n = `topic${suffix}`
    try {
      await git('init', '--quiet', main)
      await git('-C', main, 'symbolic-ref', 'HEAD', `refs/heads/${n}`)
      const { stdout: tree } = await git('-C', main, 'write-tree')
      const identity = ['-c', 'user.name=Orca Test', '-c', 'user.email=orca@example.test']
      const commitTree = ['commit-tree', tree.trim(), '-m', 'Fixture']
      const { stdout: commit } = await git('-C', main, ...identity, ...commitTree)
      await git('-C', main, 'update-ref', 'HEAD', commit.trim())
      await git('-C', main, 'remote', 'add', 'origin', '.')
      await git('-C', main, 'update-ref', `refs/remotes/origin/${n}`, 'HEAD')
      await git('-C', main, 'branch', `--set-upstream-to=origin/${n}`, n)

      const { stdout: porcelain } = await git(
        '-C',
        main,
        '-c',
        'core.quotePath=false',
        'status',
        '--porcelain=v2',
        '--branch'
      )
      const lines = porcelain.split('\n')
      expect(lines.find((line) => line.startsWith('# branch.head '))).toBe(`# branch.head ${n}`)
      expect(lines.find((line) => line.startsWith('# branch.upstream '))).toBe(
        `# branch.upstream origin/${n}`
      )

      const status = await getStatus(main, { includeLineStats: false })
      expect.soft(status.branch).toBe(`refs/heads/${n}`)
      expect.soft(status.upstreamStatus?.upstreamName).toBe(`origin/${n}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
