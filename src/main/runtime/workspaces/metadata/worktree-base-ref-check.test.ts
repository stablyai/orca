import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { WORKTREE_SET_METHOD } from '../../rpc/methods/workspaces/worktree-set-method'

async function checkoutWithBaseRef(kind: Repo['kind'] = 'git') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-base-ref-')))
  onTestFinished(() => removeTempDirs([root]))
  const git = (...argv: string[]) => gitExecFileAsync(argv, { cwd: root })
  const author = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
  await git('init', '--quiet')
  await git(...author, 'commit', '--quiet', '--allow-empty', '-m', 'base')
  await git('branch', 'release-1.0')
  await git('update-ref', 'refs/remotes/origin/release-2.0', 'HEAD')
  const [{ path }] = await listWorktreesStrict(root)
  // updateRepo stays unstubbed, so a write to the repo default would throw.
  const repo: Repo = { id: 'repo', path, displayName: 'repo', badgeColor: 'blue', addedAt: 1, kind }
  const id = `repo::${path}`
  const rows: Record<string, WorktreeMeta> = {
    [id]: mergeWorktreeMetaForWrite(undefined, { comment: 'before', baseRef: 'release-1.0' })
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => [repo],
      getRepo: () => repo,
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (rowId) => rows[rowId],
      setWorktreeMeta: (target, updates) =>
        (rows[target.id] = mergeWorktreeMetaForWrite(rows[target.id], updates))
    })
  )
  const dispatcher = new RpcDispatcher({ runtime, methods: [WORKTREE_SET_METHOD] })
  return {
    row: () => rows[id],
    set: (params: { baseRef: string | null; comment?: string }) =>
      dispatcher.dispatch({
        id: 'set',
        authToken: 'test',
        method: 'worktree.set',
        params: { worktree: `id:${id}`, checkBaseRef: true, ...params }
      })
  }
}

it.each([
  { name: 'a ref with no commit here', kind: 'git', baseRef: 'release-3.0' },
  // rev-parse --verify succeeds for an exclusion.
  { name: 'an exclusion', kind: 'git', baseRef: '^release-1.0' },
  { name: 'a folder project', kind: 'folder', baseRef: null }
] satisfies { name: string; kind: Repo['kind']; baseRef: string | null }[])(
  'refuses $name and writes nothing',
  async ({ kind, baseRef }) => {
    const { row, set } = await checkoutWithBaseRef(kind)

    expect(await set({ baseRef, comment: 'after' })).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    expect(row()).toMatchObject({ comment: 'before', baseRef: 'release-1.0' })
  }
)

it("saves the worktree's own base ref, and null drops it", async () => {
  const { row, set } = await checkoutWithBaseRef()

  expect(await set({ baseRef: 'origin/release-2.0' })).toMatchObject({
    ok: true,
    result: { worktree: { baseRef: 'origin/release-2.0' } }
  })
  expect(row().baseRef).toBe('origin/release-2.0')

  expect(await set({ baseRef: null })).toMatchObject({ ok: true })
  expect(row().baseRef).toBeUndefined()
})
