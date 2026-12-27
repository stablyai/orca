import { expect, it } from 'vitest'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import { WorktreeSet } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import { WORKTREE_SET_METHOD } from '../../rpc/methods/workspaces/worktree-set-method'
import { OWNER_RPC_CALLER_SCOPE } from '../../rpc/callers/rpc-caller-scope'

const ID = 'repo::/proj'
const repo = {
  id: 'repo',
  path: '/proj',
  displayName: 'proj',
  badgeColor: 'blue',
  addedAt: 1,
  kind: 'folder' as const
}

it.each([
  ['takes the name while the workspace has an automatic one', undefined, 'from Windows'],
  ['keeps a name chosen on the host after the write was asked for', 'chosen here', 'chosen here']
])('%s', async (_name, chosenMeanwhile, expected) => {
  const row: WorktreeMeta = {
    ...WORKTREE_META_PERSISTED_DEFAULTS,
    instanceId: 'root',
    hostId: 'local',
    displayName: '',
    displayNameIsPinned: false,
    comment: '',
    isUnread: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  const rows: Record<string, WorktreeMeta> = { [ID]: row }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: () => repo,
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (id) => rows[id],
      setWorktreeMeta: (target, updates) => (rows[target.id] = { ...rows[target.id], ...updates })
    })
  )
  const params = WorktreeSet.parse({
    worktree: `id:${ID}`,
    displayName: 'from Windows',
    onlyIfNameAutomatic: true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these.
  const context = { runtime, callerScope: OWNER_RPC_CALLER_SCOPE } as unknown as RpcContext
  const written = WORKTREE_SET_METHOD.handler(params, context)
  if (chosenMeanwhile) {
    rows[ID] = { ...rows[ID], displayName: chosenMeanwhile, displayNameIsPinned: true }
  }
  await written
  expect(rows[ID]).toMatchObject({ displayName: expected, displayNameIsPinned: true })
})
