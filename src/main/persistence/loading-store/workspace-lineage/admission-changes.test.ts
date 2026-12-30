import { WorktreeCreate } from '#shared/rpc-contract/workspaces/worktree-create-params'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { composeWorktreeId } from '#shared/worktree/id'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  writeDataFile
} from '../../persistence-test-harness'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { RuntimeWorktreeLineageController } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-controller'
import { botCreatedLineage } from '../../../runtime/workspaces/lineage/runtime-bot-created-lineage'
import { assertExplicitParentBeforeCheckout } from '../../../runtime/workspaces/lineage/runtime-project-lineage'
import { recordWorkspaceLineageForCreatedWorktree } from '../../../workspaces/creation/local/local-create-lineage'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-late-parent-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const task = { coordinatorHandle: 'term_coordinator', taskId: 'task', orchestrationRunId: 'run' }
const active = { parentWorkspace: 'folder:active', parentWorkspaceOrigin: 'manual' } as const

function fixture() {
  const repo = makeRepo({ id: 'repo', path: join(testState.dir, 'repo'), kind: 'git' })
  const id = composeWorktreeId(repo.id, repo.path)
  const folder = {
    id: 'active',
    projectId: 'other',
    projectGroupId: 'group',
    name: 'active',
    folderPath: join(testState.dir, 'active'),
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
  const defaults = getDefaultPersistedState(testState.dir)
  writeDataFile({
    ...defaults,
    repos: [repo],
    folderWorkspaces: [folder],
    worktreeMeta: {
      [id]: { ...WORKTREE_META_PERSISTED_DEFAULTS, displayName: 'child', instanceId: 'child' }
    },
    settings: { ...defaults.settings, workspaceLineagePolicy: 'same-project' }
  })
  const store = createStore()
  const controller = new RuntimeWorktreeLineageController({
    getStore: () => store,
    getDb: () => null,
    resolveWorkspace: async () => ({ kind: 'folder', folder, hostId: 'local' }),
    showTerminal: async () => {
      throw new Error('no terminal')
    }
  })
  return { store, controller, repo, id, folder }
}

it('does not convert an active folder into an explicit parent when a task is present', async () => {
  const { controller } = fixture()
  await expect(
    controller.resolveCreate({ ...active, orchestrationContext: task }, 'local', 'target')
  ).resolves.toMatchObject({ kind: 'none', warnings: [{ details: { taskId: 'task' } }] })
  await expect(
    controller.resolveCreate(
      { parentWorkspace: active.parentWorkspace, orchestrationContext: task },
      'local',
      'target'
    )
  ).rejects.toMatchObject({ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' })
})

it('retains the admission refusal when the user relaxes the policy after checkout', async () => {
  const { controller, store, id, repo } = fixture()
  const decision = await controller.resolveCreate(active, 'local', 'target')
  expect(decision.kind).toBe('none')
  store.updateSettings({ workspaceLineagePolicy: 'any-project' })
  const result = recordWorkspaceLineageForCreatedWorktree(
    store,
    { repoId: repo.id, name: 'new', parentWorkspace: active.parentWorkspace },
    {
      ...WORKTREE_META_PERSISTED_DEFAULTS,
      id,
      repoId: repo.id,
      instanceId: 'child',
      hostId: 'local',
      displayName: 'child',
      comment: '',
      isUnread: false,
      sortOrder: 0,
      lastActivityAt: 1,
      path: repo.path,
      head: 'head',
      branch: 'main',
      isBare: false,
      isMainWorktree: true
    },
    1,
    decision
  )
  expect(result.warnings?.[0]?.code).toBe('LINEAGE_PARENT_CONTEXT_CONFLICT')
  expect(store.getWorkspaceLineage(worktreeWorkspaceKey(id))).toBeUndefined()
})

it('keeps automatic bot-home placement distinct from an explicit worker parent before checkout', async () => {
  const { controller, store, repo, folder } = fixture()
  store.updateSettings({ workspaceLineagePolicy: 'any-project' })
  const automatic = botCreatedLineage(
    { kind: 'none', warnings: [] },
    {
      home: {
        type: 'folder',
        workspaceKey: 'folder:active',
        folderWorkspace: folder,
        instanceId: null
      }
    },
    { orchestrationContext: task }
  )
  const explicit = await controller.resolveCreate(
    { parentWorkspace: active.parentWorkspace, orchestrationContext: task },
    'local'
  )
  store.updateSettings({ workspaceLineagePolicy: 'same-project' })
  expect(() => assertExplicitParentBeforeCheckout(store, repo, automatic)).not.toThrow()
  expect(() => assertExplicitParentBeforeCheckout(store, repo, explicit)).toThrow(
    expect.objectContaining({ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' })
  )
})

it('does not migrate a legacy identity while ranking path-equal worktree registrations', async () => {
  const { store, repo } = fixture()
  const { repoScans, worktreeCatalog } = new OrcaRuntimeService(store).parts.catalog
  const row = { path: repo.path, branch: 'main', head: 'head', isBare: false, isMainWorktree: true }
  vi.spyOn(repoScans, 'list').mockResolvedValue({
    ok: true,
    worktrees: [row, { ...row, path: `${repo.path}/` }]
  })
  const migrating = vi.spyOn(store, 'getWorktreeMetaForHost')
  const snapshot = await worktreeCatalog.compute([repo], true)
  expect(snapshot.worktrees).toHaveLength(1)
  expect(migrating).not.toHaveBeenCalled()
})

it('carries automatic cross-store folder origin through the create wire without changing explicit picks', async () => {
  const { controller } = fixture()
  const crossStoreParent = {
    installationId: 'remote',
    workspaceKey: 'folder:active',
    instanceId: 'active'
  } as const
  const parsed = WorktreeCreate.parse({
    repo: 'repo',
    crossStoreParent,
    crossStoreParentInferredFrom: 'active-workspace'
  })
  const input = {
    crossStoreParent,
    crossStoreParentInferredFrom: parsed.crossStoreParentInferredFrom
  }
  await expect(controller.resolveCreate(input, 'local', 'target')).resolves.toMatchObject({
    kind: 'none',
    warnings: [{ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' }]
  })
  for (const explicit of [
    { crossStoreParent },
    { ...input, parentWorkspaceOrigin: 'manual' as const },
    { ...input, crossStoreParent: { ...crossStoreParent, workspaceKey: 'worktree:other' as const } }
  ]) {
    await expect(controller.resolveCreate(explicit, 'local', 'target')).rejects.toMatchObject({
      code: 'LINEAGE_PARENT_CONTEXT_CONFLICT'
    })
  }
})
