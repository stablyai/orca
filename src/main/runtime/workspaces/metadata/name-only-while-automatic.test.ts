import { expect, it } from 'vitest'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
import { WorktreeSet } from '#shared/rpc-contract/workspaces/worktree-params'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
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

function metadataOwner() {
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
      getUI: () => ({ ...getDefaultUIState(), workspaceStatuses: [{ id: 'todo', label: 'Todo' }] }),
      getProjectGroups: () => [],
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: () => repo,
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (id) => rows[id],
      getWorktreeMetaForHost: (id, host) => (rows[id]?.hostId === host ? rows[id] : undefined),
      setWorktreeMeta: (target, updates) =>
        (rows[target.id] = mergeWorktreeMetaForWrite(rows[target.id], updates))
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these.
  const context = { runtime, callerScope: OWNER_RPC_CALLER_SCOPE } as unknown as RpcContext
  return { rows, context }
}

it('rejects mixed relocation and lineage edits before either can take effect', () => {
  const request = {
    worktree: `id:${ID}`,
    relocateStatus: { from: 'qa', to: 'todo', instanceId: 'root' }
  }
  expect(WorktreeSet.safeParse({ ...request, noParent: true }).success).toBe(false)
  expect(
    WorktreeSet.safeParse({ ...request, isUnread: false, acknowledgeAttention: true }).success
  ).toBe(false)
})

it('preserves a newer assignment back to the same column during a delayed relocation', async () => {
  const { rows, context } = metadataOwner()
  rows[ID].workspaceStatus = 'qa'
  const pending = WORKTREE_SET_METHOD.handler(
    WorktreeSet.parse({
      worktree: `id:${ID}`,
      relocateStatus: {
        from: 'qa',
        to: 'todo',
        revision: 0,
        instanceId: 'root',
        catalogOnOwner: true
      }
    }),
    context
  )
  rows[ID] = mergeWorktreeMetaForWrite(rows[ID], { workspaceStatus: 'done' })
  rows[ID] = mergeWorktreeMetaForWrite(rows[ID], {
    workspaceStatus: 'qa',
    workspaceStatusRevision: 0
  })
  expect((await pending).worktree).toMatchObject({
    workspaceStatus: 'qa',
    workspaceStatusRevision: 2
  })
  expect(rows[ID].workspaceStatus).toBe('qa')
})

it('records the first relocation even when a checkout had no metadata', () => {
  const operationId = '0d4c5925-6021-4408-82e6-7ea7c401e016'
  const saved = mergeWorktreeMetaForWrite(undefined, {
    workspaceStatus: 'todo',
    workspaceStatusMoveId: operationId
  })
  expect(saved).toMatchObject({
    workspaceStatus: 'todo',
    workspaceStatusRevision: 1,
    workspaceStatusMoveId: operationId
  })
})

it('retains the move receipt until another writer reassigns the card', async () => {
  const { rows, context } = metadataOwner()
  rows[ID].workspaceStatus = 'qa'
  const operationId = '9d55d90a-d0ed-4603-a443-2912d2179975'
  const request = WorktreeSet.parse({
    worktree: `id:${ID}`,
    relocateStatus: { from: 'qa', to: 'todo', instanceId: 'root', operationId }
  })
  await WORKTREE_SET_METHOD.handler(request, context)
  rows[ID] = mergeWorktreeMetaForWrite(rows[ID], { comment: 'Notes' })
  expect((await WORKTREE_SET_METHOD.handler(request, context)).worktree).toMatchObject({
    workspaceStatus: 'todo',
    workspaceStatusRevision: 1,
    workspaceStatusMoveId: operationId
  })
  rows[ID] = mergeWorktreeMetaForWrite(rows[ID], { workspaceStatus: 'qa' })
  expect(rows[ID].workspaceStatusMoveId).toBeUndefined()
  expect(rows[ID].workspaceStatusRevision).toBe(2)
})

it('refuses a retired destination on the catalog owner', async () => {
  const { rows, context } = metadataOwner()
  rows[ID].workspaceStatus = 'qa'
  const params = WorktreeSet.parse({
    worktree: `id:${ID}`,
    relocateStatus: { from: 'qa', to: 'retired', instanceId: 'root', catalogOnOwner: true }
  })
  await expect(WORKTREE_SET_METHOD.handler(params, context)).rejects.toThrow('destination')
  expect(rows[ID].workspaceStatus).toBe('qa')
})

it.each([
  ['qa', 'root', 'todo'],
  ['done', 'root', 'done'],
  ['qa', 'replacement', 'qa']
])(
  'relocates only the original assignment at %s on instance %s',
  async (status, instanceId, expected) => {
    const { rows, context } = metadataOwner()
    rows[ID].workspaceStatus = 'qa'
    const pending = WORKTREE_SET_METHOD.handler(
      WorktreeSet.parse({
        worktree: `id:${ID}`,
        relocateStatus: { from: 'qa', to: 'todo', instanceId: 'root', catalogOnOwner: true }
      }),
      context
    )
    rows[ID] = { ...rows[ID], instanceId, workspaceStatus: status }
    if (instanceId === 'replacement') {
      await expect(pending).rejects.toThrow('selector_not_found')
    } else {
      expect((await pending).worktree.workspaceStatus).toBe(expected)
    }
    expect(rows[ID].workspaceStatus).toBe(expected)
  }
)

it.each([
  ['takes the name while the workspace has an automatic one', undefined, 'from Windows'],
  ['keeps a name chosen on the host after the write was asked for', 'chosen here', 'chosen here']
])('%s', async (_name, chosenMeanwhile, expected) => {
  const { rows, context } = metadataOwner()
  const params = WorktreeSet.parse({
    worktree: `id:${ID}`,
    displayName: 'from Windows',
    onlyIfNameAutomatic: true
  })
  const written = WORKTREE_SET_METHOD.handler(params, context)
  if (chosenMeanwhile) {
    rows[ID] = { ...rows[ID], displayName: chosenMeanwhile, displayNameIsPinned: true }
  }
  await written
  expect(rows[ID]).toMatchObject({ displayName: expected, displayNameIsPinned: true })
})
