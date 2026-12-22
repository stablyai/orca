// A cached scan is reused for 30 seconds; a checkout made with plain Git inside that window still resolves.
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

it('finds a checkout added with plain Git right after a scan', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-outside-checkout-')))
  onTestFinished(() => removeTempDirs([root]))
  const main = join(root, 'repo')
  const git = (...argv: string[]) => gitExecFileAsync(argv, { cwd: root })
  await git('init', '--quiet', main)
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
  const noHooks = ['-c', `core.hooksPath=${join(root, 'no-hooks')}`]
  await git('-C', main, ...identity, ...noHooks, 'commit', '-q', '--allow-empty', '-m', 'base')
  const repo = {
    id: 'repo',
    path: main,
    displayName: 'repo',
    badgeColor: 'blue',
    addedAt: 1,
    kind: 'git' as const
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
    })
  )
  const byId = join(root, 'by-id')
  const byPath = join(root, 'by-path')

  await runtime.showManagedWorktree(`path:${main}`)
  await git('-C', main, 'worktree', 'add', '--quiet', byId)
  expect(resolve((await runtime.showManagedWorktree(`id:repo::${byId}`)).path)).toBe(byId)
  await git('-C', main, 'worktree', 'add', '--quiet', byPath)
  expect(resolve((await runtime.showManagedWorktree(`path:${byPath}`)).path)).toBe(byPath)
  await expect(runtime.showManagedWorktree(`path:${join(root, 'gone')}`)).rejects.toThrow(
    'selector_not_found'
  )
})
