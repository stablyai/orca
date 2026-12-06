import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { verifyWorkspaceCleanupDiscardHead } from './workspace-cleanup-discard-guard'

it('pins a detached commit without overwriting another recovery ref and refuses a checkout identity change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-cleanup-discard-head-'))
  const git = async (...args: string[]) =>
    (await gitExecFileAsync(args, { cwd: root })).stdout.trim()
  const commit = async (content: string) => {
    await writeFile(join(root, 'tracked.txt'), content)
    await git('add', 'tracked.txt')
    await git(
      '-c',
      'user.name=Cleanup fixture',
      '-c',
      'user.email=cleanup@example.invalid',
      'commit',
      '-m',
      content
    )
    return git('rev-parse', 'HEAD')
  }
  try {
    await git('init')
    const head = await commit('first')
    await git('checkout', '--detach', head)
    const checkout = { path: root, branch: 'HEAD', head, isBare: false, isMainWorktree: false }
    const expected = { ref: null, head }
    await verifyWorkspaceCleanupDiscardHead(checkout, expected)
    await verifyWorkspaceCleanupDiscardHead(checkout, expected)
    const ref = `refs/orca/cleanup/detached/${head}`
    expect(await git('rev-parse', '--verify', ref)).toBe(head)

    await git('checkout', '-b', 'replacement')
    await expect(verifyWorkspaceCleanupDiscardHead(checkout, expected)).rejects.toThrow(
      'Checkout branch or HEAD changed'
    )
    const replacement = await commit('replacement')
    await git('checkout', '--detach', head)
    await git('update-ref', ref, replacement)
    await expect(verifyWorkspaceCleanupDiscardHead(checkout, expected)).rejects.toThrow()
    expect(await git('rev-parse', '--verify', ref)).toBe(replacement)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
