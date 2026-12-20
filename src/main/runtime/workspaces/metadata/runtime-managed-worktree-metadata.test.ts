import { expect, it } from 'vitest'
import { updateRuntimeManagedWorktreeMetadata } from './runtime-managed-worktree-metadata'
import { installWorkspaceAccountPinStore } from '../../../providers/accounts/workspace-account-pin'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the members exercised by the unit under test.
  return value as T
}

it('refuses a removed account pin before Move to Project writes, so the parent stays recorded', async () => {
  const workerId = 'repo-demo::/work/wt-pinned'
  const lineage = new Map([[workerId, { worktreeId: workerId, parentWorktreeId: 'parent' }]])
  const store = stub<RuntimeStore>({
    getRepos: () => [{ id: 'repo-demo', path: '/repos/demo' }],
    getWorktreeMeta: () => undefined,
    peekWorktreeMetaForHost: () => undefined,
    getWorktreeLineage: (id: string) => lineage.get(id),
    getWorkspaceLineage: () => undefined,
    removeWorktreeLineage: (target: { id: string }) => lineage.delete(target.id),
    setWorktreeMeta: () => undefined,
    getActiveWslProjectMove: () => null
  })
  const worker = stub<ResolvedWorktree>({ id: workerId, repoId: 'repo-demo', hostId: 'local' })
  installWorkspaceAccountPinStore(
    stub({
      getRepoForHost: () => undefined,
      peekWorktreeMetaForHost: () => undefined,
      getSettings: () => ({ claudeManagedAccounts: [], codexManagedAccounts: [] })
    })
  )
  try {
    await expect(
      updateRuntimeManagedWorktreeMetadata({
        selector: `id:${workerId}`,
        updates: { claudeAccountId: 'claude-removed', lineage: { noParent: true } },
        store,
        ports: {
          resolveWorktree: async () => worker,
          resolveParent: async () => {
            throw new Error('unused')
          },
          validateParent: () => {},
          invalidateResolved: () => {},
          invalidateScan: () => {},
          notifyChanged: () => {},
          showWorktree: async () => stub(worker)
        }
      })
    ).rejects.toThrow(/no longer saved/)
    expect(lineage.get(workerId)?.parentWorktreeId).toBe('parent')
  } finally {
    installWorkspaceAccountPinStore(undefined)
  }
})
