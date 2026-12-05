import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getStatus } from './status-read'

it('distinguishes a branch named (detached) from detached HEAD at the same commit', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'orca-status-branch-'))
  const git = (...args: string[]) => gitExecFileAsync(args, { cwd })
  try {
    await git('init', '--quiet')
    await git('symbolic-ref', 'HEAD', 'refs/heads/(detached)')
    const { stdout: tree } = await git('write-tree')
    const { stdout: commit } = await git(
      '-c',
      'user.name=Orca Test',
      '-c',
      'user.email=orca@example.test',
      '-c',
      'commit.gpgSign=false',
      'commit-tree',
      tree.trim(),
      '-m',
      'Fixture'
    )
    const head = commit.trim()
    await git('update-ref', 'HEAD', head)
    const attached = await getStatus(cwd, { includeLineStats: false })
    await git('checkout', '--quiet', '--detach', head)
    const detached = await getStatus(cwd, { includeLineStats: false })
    expect([attached.branch, detached.branch]).toEqual(['refs/heads/(detached)', undefined])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
