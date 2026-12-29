// `orca reference add` writes through the identity `reference.list` reports (#53244).
import { expect, it } from 'vitest'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../orca-runtime'
import { OWNER_RPC_CALLER_SCOPE } from '../rpc/callers/rpc-caller-scope'
import type { WorktreeMeta } from '#shared/worktree/meta-types'

const REPO = {
  id: 'repo',
  path: '/proj',
  displayName: 'proj',
  badgeColor: 'blue',
  addedAt: 1,
  kind: 'folder' as const
}
const SESSION_ID = 'repo::/proj::workspace:uuid-1'

function meta(instanceId: string): WorktreeMeta {
  return {
    instanceId,
    hostId: 'local',
    displayName: instanceId,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

it('resolves the identity selector reference.list reports for a folder-project session', async () => {
  const rows: Record<string, WorktreeMeta> = {
    'repo::/proj': meta('root'),
    [SESSION_ID]: meta('uuid-1')
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getRepos: () => [REPO],
      getRepo: (id) => (id === REPO.id ? REPO : undefined),
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (id) => rows[id],
      setWorktreeMeta: (target, updates) => (rows[target.id] = { ...rows[target.id], ...updates })
    })
  )
  const { worktree } = await runtime.parts.catalog.listWorkspaceReferences(`id:${SESSION_ID}`)
  expect(worktree.identity?.key).toBe('wt2:local:uuid-1')

  await runtime.parts.workspaces.updateManagedWorktreeMeta(
    'identity:wt2:local:uuid-1',
    { comment: 'note' },
    OWNER_RPC_CALLER_SCOPE
  )

  expect(rows[SESSION_ID].comment).toBe('note')
})

it('reads model settings from the registered task folder of only the selected instance', async () => {
  const instance = '11111111-1111-4111-8111-111111111111'
  const id = `repo::/proj::workspace:${instance}`
  const rows: Record<string, WorktreeMeta> = {
    'repo::/proj': meta('root'),
    [id]: { ...meta(instance), taskFolderRoot: '/tasks/one' }
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getRepos: () => [REPO, { ...REPO, executionHostId: 'runtime:paired' }],
      getRepo: (key) => (key === REPO.id ? REPO : undefined),
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (key) => rows[key]
    })
  )
  expect((await runtime.parts.catalog.showManagedWorktree(`id:${id}`)).path).toBe('/tasks/one')
  expect(await runtime.parts.chats.modelCatalogWorkspaceFolder.resolve(`id:${id}`)).toBe(
    '/tasks/one'
  )
  expect(
    await runtime.parts.chats.modelCatalogWorkspaceFolder.resolve(
      'id:repo::/proj::workspace:22222222-2222-4222-8222-222222222222'
    )
  ).toBeNull()
})
