import { expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'

const { readTranslatedWorktreeGraph } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn()
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
// Fixture paths do not exist; the admin fingerprint would only time out against them.
vi.mock('../../../runtime/workspaces/catalog/repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier: () => undefined
}))

import { composeWorktreeId } from '../../../../shared/worktree/id'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { WorktreeRecordsUnreadableError } from '../../../git/worktrees/catalog/worktree-list-from-records'
import { WslBridgeOfflineError } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'

it.each([
  ['its bridge is offline', '/repos/p1', new WslBridgeOfflineError('qaf116a')],
  ['its Git records are unreadable', '/repos/p2', new WorktreeRecordsUnreadableError('/repos/p2')]
])('keeps the stored rows of a project while %s', async (_reason, path, failure) => {
  const repo: Repo = {
    id: path,
    path,
    displayName: 'p1',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
  const w1 = composeWorktreeId(repo.id, `${path}-w1`)
  const meta = { [w1]: mergeWorktreeMetaForWrite(undefined, { displayName: 'w1' }) }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    getAllWorktreeMeta: () => meta,
    getProjectHostSetups: () => [],
    setWorktreeMeta: (target, updates) =>
      (meta[target.id] = mergeWorktreeMetaForWrite(meta[target.id], updates))
  })
  readTranslatedWorktreeGraph.mockRejectedValue(failure)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads repos and worktree meta, which this store fake serves.
  const desktopStore = store as unknown as Store
  const result = await listDetectedWorktreesForCapturedRepo(desktopStore, repo, () => true)

  expect(result).toMatchObject({ authoritative: false, source: 'metadata-fallback' })
  expect(result && 'worktrees' in result ? result.worktrees.map((w) => w.id).sort() : []).toEqual(
    [composeWorktreeId(repo.id, path), w1].sort()
  )
})
