import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { createRealGitHistoryFixture } from '../../shared/git/history/git-history-real-git.test-fixture'
import { getPinnedRecipeRepoUrl } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-repo-url'
import { addWorktree } from '../git/worktrees/creation/worktree-add'
import { resolveProvisionedRootSource } from './provisioned-root-source'

it('pins the selected tracking branch even when that branch and the local default move', async () => {
  const { root, git, cleanup } = await createRealGitHistoryFixture('orca-pin-vm-source-')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'empty-git-config'))
  try {
    await git(['init', '-b', 'main'], root)
    await git(['config', 'user.name', 'Fixture'], root)
    await git(['config', 'user.email', 'fixture@example.invalid'], root)
    await git(['commit', '--allow-empty', '-m', 'selected commit'], root)
    const selected = (await git(['rev-parse', 'HEAD'], root)).stdout.trim()
    await git(['remote', 'add', 'upstream', 'https://fixture-token@example.invalid/org/repo'], root)
    await git(['update-ref', 'refs/remotes/upstream/topic/one', selected], root)
    await git(['commit', '--allow-empty', '-m', 'desktop-only commit'], root)

    const source = await resolveProvisionedRootSource(
      { cwd: root },
      undefined,
      'upstream/topic/one',
      true
    )
    expect(source).toEqual({
      ref: 'refs/heads/topic/one',
      head: selected,
      remoteUrl: 'https://fixture-token@example.invalid/org/repo'
    })
    if (!source || 'unsupportedFetchMapping' in source) {
      throw new Error('Expected a pinned source')
    }
    expect(getPinnedRecipeRepoUrl(source.remoteUrl)).toBe('https://example.invalid/org/repo')
    expect(await resolveProvisionedRootSource({ cwd: root }, undefined, 'main', true)).toBeNull()

    await git(['update-ref', 'refs/remotes/upstream/topic/one', 'HEAD'], root)
    await git(['update-ref', `refs/heads/${selected}`, 'HEAD'], root)
    const checkout = join(root, 'workspace')
    await addWorktree(root, checkout, 'workspace', source.head)
    expect((await git(['rev-parse', 'HEAD'], checkout)).stdout.trim()).toBe(selected)

    await git(
      ['config', 'remote.upstream.fetch', '+refs/heads/topic/one:refs/remotes/upstream/topic/one'],
      root
    )
    expect(
      await resolveProvisionedRootSource({ cwd: root }, undefined, 'upstream/topic/one', true)
    ).toEqual({ unsupportedFetchMapping: true })
  } finally {
    vi.unstubAllEnvs()
    await cleanup()
  }
})
