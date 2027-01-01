import { execFileSync } from 'node:child_process'
import { SettingsUpdate } from '#shared/rpc-contract/client-ui/client-settings-params'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
import { composeWorktreeId } from '#shared/worktree/id'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { RuntimeManagedWorktreeCreateArgs } from '../../../runtime/workspaces/creation/runtime-managed-worktree-create-types'
import { recordWorkspaceLineageForCreatedWorktree } from '../../../workspaces/creation/local/local-create-lineage'
import { createLocalWorktree } from '../../../workspaces/creation/local/create-local-worktree'
import {
  WorktreeCreateIdempotencyLedger,
  worktreeCreateDedupeOptions
} from '../../../runtime/workspaces/creation/worktree-create-idempotency'
import { assertExplicitParentBeforeCheckout } from '../../../runtime/workspaces/lineage/runtime-project-lineage'
import { WorkspaceRowsProducer } from '../../../runtime/sidebar-inputs/workspace-rows/workspace-rows-producer'
import { projectRepoWorktreeRows } from '../../../runtime/workspaces/catalog/repo-worktree-row-resolution'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import { RuntimeClientSettingsController } from '../../../runtime/client/settings/runtime-client-settings'
import { pruneLineageForMissingRepoWorktrees } from '../../../workspaces/catalog/worktree-lineage-pruning'
import { RuntimeWorktreeLineageController } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-controller'
import { recordCreatedWorktreeLineage } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import {
  closeTestStores,
  testState,
  createStore,
  writeDataFile,
  readPersistedState
} from '../../persistence-test-harness'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { child, foreign, sibling, edge, seed } from './project-lineage-fixture'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'

describe('project-scoped persisted lineage', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-lineage-'))
  })
  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('rejects unrecognized host policy values on the settings wire', () => {
    for (const workspaceLineagePolicy of ['same-project', 'any-project']) {
      expect(SettingsUpdate.parse({ workspaceLineagePolicy })).toEqual({ workspaceLineagePolicy })
    }
    expect(SettingsUpdate.safeParse({ workspaceLineagePolicy: 'unrecognized' }).success).toBe(false)
  })

  function catalogFixture(kind: 'folder' | 'git' = 'folder', hiddenCycle = false) {
    seed({}, hiddenCycle)
    const saved = readPersistedState()
    const ids = saved.repos.map((repo) => {
      const path = join(testState.dir, repo.id)
      if (kind === 'git') {
        execFileSync('git', ['init', '--quiet', path])
      }
      repo.path = path
      repo.kind = kind
      const setup = saved.projectHostSetups.find((row) => row.repoId === repo.id)!
      setup.path = path
      return composeWorktreeId(repo.id, path)
    })
    const [one, two, three] = ids
    saved.worktreeMeta = Object.fromEntries(
      ids.map((id, index) => [
        id,
        {
          ...WORKTREE_META_PERSISTED_DEFAULTS,
          displayName: saved.repos[index].displayName,
          isUnread: false,
          sortOrder: index,
          lastActivityAt: 1,
          ...(index || hiddenCycle ? { instanceId: id, hostId: 'local' as const } : {}),
          projectId:
            index === 1 || (hiddenCycle && index === 2)
              ? 'github:example/project-b'
              : 'github:example/project-a',
          projectHostSetupId: saved.repos[index].id,
          comment: 'original'
        }
      ])
    )
    saved.settings.workspaceDir = join(testState.dir, 'created')
    writeDataFile(saved)
    const store = createStore()
    const runtime = new OrcaRuntimeService(store)
    const create = (lineage?: RuntimeManagedWorktreeCreateArgs['lineage']) =>
      runtime.parts.workspaceCreation.createManagedWorktree({
        repoSelector: 'id:repo-a',
        name: 'child',
        comment: 'operator note',
        activate: false,
        setupOnly: true,
        lineage
      })
    const snapshot = async () => {
      await store.flushPendingOrThrowAsync()
      const state = readPersistedState()
      const keys = [
        'worktreeMeta',
        'worktreeMetaByIdentity',
        'worktreeIdentityAliases',
        'worktreeLineageById',
        'workspaceLineageByChildKey',
        'crossStoreLineageByChildKey',
        'folderWorkspaces',
        'repos',
        'projects',
        'projectHostSetups'
      ] as const
      return Object.fromEntries(keys.map((key) => [key, state[key]]))
    }
    return { store, runtime, create, snapshot, one, two, three }
  }

  it.each(['folder', 'git'] as const)(
    'rejects foreign parents on a cold %s catalog without writes',
    async (kind) => {
      const { store, runtime, create, snapshot, one, two } = catalogFixture(kind)
      const before = await snapshot()
      const conflict = { code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' }
      const lineage = { parentWorktree: `id:${two}` }
      if (kind === 'git') {
        await expect(
          createLocalWorktree(
            { repoId: 'repo-a', name: 'forbidden', parentWorkspace: worktreeWorkspaceKey(two) },
            store.getRepo('repo-a')!,
            store,
            null,
            runtime
          )
        ).rejects.toMatchObject(conflict)
        expect(await snapshot()).toEqual(before)
      }
      await expect(create(lineage)).rejects.toMatchObject(conflict)
      expect(await snapshot()).toEqual(before)
      await expect(
        runtime.parts.workspaces.updateManagedWorktreeMeta(
          `id:${one}`,
          {
            comment: 'must not persist',
            lineage
          },
          undefined
        )
      ).rejects.toMatchObject(conflict)
      expect(await snapshot()).toEqual(before)
      expect(existsSync(join(testState.dir, 'created'))).toBe(false)
    }
  )

  it('rejects a hidden runtime cycle before saving a simultaneous comment edit', async () => {
    const { store, runtime, snapshot, one, two, three } = catalogFixture('folder', true)
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    store.setWorktreeLineage(hostWorktreeTarget({ id: two, hostId: 'local' }), edge(two, one))
    store.setWorktreeLineage(hostWorktreeTarget({ id: one, hostId: 'local' }), edge(one, three))
    store.updateSettings({ workspaceLineagePolicy: 'same-project' })
    const before = await snapshot()
    await expect(
      runtime.parts.workspaces.updateManagedWorktreeMeta(
        `id:${three}`,
        {
          comment: 'must not persist',
          lineage: { parentWorktree: `id:${two}` }
        },
        undefined
      )
    ).rejects.toMatchObject({ code: 'LINEAGE_PARENT_CYCLE' })
    expect(await snapshot()).toEqual(before)
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    expect(store.getWorktreeLineage(two)?.parentWorktreeId).toBe(one)
    expect(store.getWorktreeLineage(one)?.parentWorktreeId).toBe(three)
  })

  it.each(['unchanged', 'reassigned', 'replaced parent'])(
    'restores hidden placement only while current (%s)',
    async (change) => {
      const { store, runtime, one, two, three } = catalogFixture('folder', true)
      const original = edge(two, one)
      store.updateSettings({ workspaceLineagePolicy: 'any-project' })
      store.setWorktreeLineage(hostWorktreeTarget({ id: two, hostId: 'local' }), original)
      store.updateSettings({ workspaceLineagePolicy: 'same-project' })
      expect(store.getWorktreeLineage(two)).toBeUndefined()
      const target = hostWorktreeTarget({ id: two, hostId: 'local' })
      const prior = { installationId: 'old', botId: 'old', how: 'created' as const }
      store.setWorktreeMeta(target, { botOwner: prior })
      const handoverId = 'temporary-move'
      const move = { parentWorktree: `id:${three}`, handoverId }
      await runtime.parts.workspaces.updateManagedWorktreeMeta(
        `id:${two}`,
        {
          lineage: move,
          handedOverBotOwner: { installationId: 'new', botId: 'new', how: 'handed-over' }
        },
        undefined
      )
      const rollback = () =>
        runtime.parts.workspaces.updateManagedWorktreeMeta(
          `id:${two}`,
          {
            comment: 'restored',
            lineage: { noParent: true, ifParentWorkspace: worktreeWorkspaceKey(three), handoverId }
          },
          undefined
        )
      if (change === 'reassigned') {
        // Even a later explicit choice of the same parent supersedes the temporary move.
        await runtime.parts.workspaces.updateManagedWorktreeMeta(
          `id:${two}`,
          { lineage: { parentWorktree: `id:${three}` } },
          undefined
        )
      } else if (change === 'replaced parent') {
        store.setWorktreeMeta(hostWorktreeTarget({ id: one, hostId: 'local' }), {
          instanceId: 'new-parent'
        })
      }
      if (change !== 'unchanged') {
        await expect(rollback()).rejects.toThrow('lineage_parent_changed')
      } else {
        expect(store.getWorktreeMeta(two)?.botOwner?.botId).toBe('new')
        await rollback()
        expect(store.getWorktreeMeta(two)).toMatchObject({ botOwner: prior, comment: 'restored' })
        expect(store.getWorktreeLineage(two)).toBeUndefined()
      }
      store.updateSettings({ workspaceLineagePolicy: 'any-project' })
      if (change !== 'unchanged') {
        expect(store.getWorktreeLineage(two)?.parentWorktreeId).toBe(three)
      } else {
        expect(store.getWorktreeLineage(two)).toEqual(original)
      }
    }
  )

  it('can conditionally restore a root after the temporary parent becomes hidden', async () => {
    const { store, runtime, one, two } = catalogFixture('folder', true)
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    store.setWorktreeLineage(hostWorktreeTarget({ id: two, hostId: 'local' }), edge(two, one))
    store.updateSettings({ workspaceLineagePolicy: 'same-project' })
    expect(store.getWorktreeLineage(two)).toBeUndefined()
    const lineage = { noParent: true, ifParentWorkspace: worktreeWorkspaceKey(one) }
    await runtime.parts.workspaces.updateManagedWorktreeMeta(`id:${two}`, { lineage }, undefined)
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    expect(store.getWorktreeLineage(two)).toBeUndefined()
  })

  it('keeps task provenance when an inferred folder-create parent cannot be used', async () => {
    const { store, create, two } = catalogFixture()
    const orchestrationContext = {
      coordinatorHandle: 'term_coordinator',
      taskId: 'task_dependency',
      orchestrationRunId: 'run_original'
    }
    const outcomes = [
      [
        await create({ envParentWorkspace: `id:${two}`, orchestrationContext }),
        [two, 'term_coordinator']
      ],
      [
        await create({
          crossStoreParent: {
            installationId: 'other-install',
            workspaceKey: 'worktree:other::/parent',
            instanceId: 'other-parent'
          },
          crossStoreParentInferredFrom: 'terminal-context',
          callerTerminalHandle: 'term_original',
          orchestrationContext
        }),
        ['other-install', 'term_original']
      ]
    ] as const
    for (const [result, refs] of outcomes) {
      expect(result.warnings?.[0]?.code).toBe('LINEAGE_PARENT_CONTEXT_CONFLICT')
      for (const ref of ['operator note', 'task_dependency', 'run_original', ...refs]) {
        expect(result.worktree.comment).toContain(ref)
      }
      expect(store.getWorkspaceLineage(worktreeWorkspaceKey(result.worktree.id))).toBeUndefined()
    }
    expect(store.getAllCrossStoreWorkspaceLineage()).toEqual({})
  })

  it('allows ambiguous inferred cwd only for a root-only folder, never for an explicit pick', async () => {
    const { store, create, three, runtime } = catalogFixture()
    const cwd = { cwdParentWorktree: `id:${three}`, cwdParentAmbiguous: true } as const
    const root = await create(cwd)
    expect(root.warnings?.[0]?.code).toBe('LINEAGE_PARENT_CONTEXT_MISSING')
    expect(store.getWorktreeLineage(root.worktree.id)).toBeUndefined()
    const fail = vi
      .spyOn(runtime.parts.catalog.workspaceSelectors, 'resolveWorkspace')
      .mockRejectedValue(new Error('selector_ambiguous'))
    try {
      await expect(create({ ...cwd, parentWorktree: 'name:ambiguous' })).rejects.toMatchObject({
        code: 'LINEAGE_PARENT_AMBIGUOUS'
      })
    } finally {
      fail.mockRestore()
    }
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    const unrestricted = await create(cwd)
    expect(unrestricted.worktree.comment).toBe('operator note')
    expect(store.getWorktreeLineage(unrestricted.worktree.id)).toBeUndefined()
  })

  it('keeps a folder at the root until a confirmed same-project reparent', async () => {
    const { store, runtime, create, three } = catalogFixture()
    expect(runtime.parts.host.getStatus()).toMatchObject({
      workspaceLineagePolicy: 'same-project',
      capabilities: expect.arrayContaining(['workspace.lineage-policy.v1'])
    })
    expect(runtime.parts.host.getClientSettings().workspaceLineagePolicy).toBe('same-project')
    const root = await create()
    expect(root.worktree).toMatchObject({
      projectId: 'github:example/project-a',
      projectHostSetupId: 'repo-a',
      comment: 'operator note'
    })
    const lineage = { parentWorktree: `id:${three}` }
    const requested = await create(lineage)
    expect(requested.warnings?.[0]?.code).toBe('LINEAGE_PARENT_CONTEXT_MISSING')
    expect(store.getWorktreeLineage(requested.worktree.id)).toBeUndefined()
    await runtime.parts.workspaces.updateManagedWorktreeMeta(
      `id:${root.worktree.id}`,
      { lineage },
      undefined
    )
    expect(store.getWorktreeLineage(root.worktree.id)?.parentWorktreeId).toBe(three)
    expect(
      store.getWorkspaceLineage(worktreeWorkspaceKey(root.worktree.id))?.parentWorkspaceKey
    ).toBe(worktreeWorkspaceKey(three))
  })

  it.each(['policy', 'ownership', 'missing admission', 'runtime policy'])(
    'keeps the new workspace at the root after a late change (%s)',
    async (change) => {
      const { store, runtime, create, two, three } = catalogFixture()
      const parent = change === 'ownership' ? three : two
      const parentWorkspace = worktreeWorkspaceKey(parent)
      if (change !== 'ownership') {
        store.updateSettings({ workspaceLineagePolicy: 'any-project' })
      }
      const { worktree } = await create()
      const resolution = await runtime.parts.projects.resolveLineageForWorktreeCreate(
        { parentWorkspace, parentWorkspaceOrigin: 'manual' },
        store.getRepo('repo-a')
      )
      expect(resolution.kind).toBe('lineage')
      if (change === 'ownership') {
        store.setWorktreeMeta(hostWorktreeTarget({ id: parent, hostId: 'local' }), {
          projectId: 'github:example/project-b'
        })
      } else {
        store.updateSettings({ workspaceLineagePolicy: 'same-project' })
      }
      const recorded =
        change === 'runtime policy'
          ? recordCreatedWorktreeLineage(store, worktree, resolution)
          : recordWorkspaceLineageForCreatedWorktree(
              store,
              { repoId: 'repo-a', name: 'child', parentWorkspace },
              worktree,
              1,
              change === 'missing admission' ? undefined : resolution
            )
      expect(recorded.lineage).toBeNull()
      expect(recorded.workspaceLineage).toBeNull()
      expect(recorded.warnings?.[0]?.code).toBe('LINEAGE_PARENT_CONTEXT_CONFLICT')
      expect(store.getWorktreeLineage(worktree.id)).toBeUndefined()
      expect(store.getWorkspaceLineage(worktreeWorkspaceKey(worktree.id))).toBeUndefined()
      expect(worktree.comment).toBe(store.getWorktreeMeta(worktree.id)?.comment)
      expect(worktree.comment).toMatch(/^operator note\n\n/)
      expect(worktree.comment).toContain(parentWorkspace)
    }
  )

  it('keeps a same-project parent when policy tightens during resolution', async () => {
    const { store, runtime, three } = catalogFixture()
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    const pending = runtime.parts.projects.resolveLineageForWorktreeCreate(
      { parentWorktree: `id:${three}` },
      store.getRepo('repo-a')!
    )
    store.updateSettings({ workspaceLineagePolicy: 'same-project' })
    await expect(pending).resolves.toMatchObject({ kind: 'lineage' })
  })

  it.each(['path', 'id'])('admits external %s without metadata writes', async (kind) => {
    const { store, runtime, snapshot } = catalogFixture('git')
    const path = store.getRepo('repo-a')!.path
    const external = join(testState.dir, 'external')
    const author = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
    execFileSync('git', [...author, 'commit', '--allow-empty', '-qm', 'initial'], { cwd: path })
    const selectors = runtime.parts.catalog.workspaceSelectors
    await selectors.resolveWorkspace(`path:${path}`)
    execFileSync('git', ['-C', path, 'worktree', 'add', '-q', '-b', 'external', external])
    const before = await snapshot()
    const id = composeWorktreeId('repo-a', external)
    const selector = kind === 'id' ? `id:${id}` : `path:${external}`
    const found = await selectors.resolveWorkspace(selector, { readOnlyAdmission: true })
    expect(found).toMatchObject({ kind: 'worktree', worktree: { path: external } })
    expect(await snapshot()).toEqual(before)
  })

  it('still resolves a cached checkout when a new fleet scan is unavailable', async () => {
    const { runtime, three } = catalogFixture()
    const { workspaceSelectors, worktreeCatalog } = runtime.parts.catalog
    const id = `id:${three}`
    await workspaceSelectors.resolveWorkspace(id)
    const unavailable = vi
      .spyOn(worktreeCatalog, 'compute')
      .mockRejectedValue(new Error('fleet unavailable'))
    try {
      await expect(workspaceSelectors.resolveWorkspace(id)).resolves.toMatchObject({
        kind: 'worktree',
        worktree: { id: three }
      })
      await expect(
        workspaceSelectors.resolveWorkspace(id, { readOnlyAdmission: true })
      ).rejects.toThrow('fleet unavailable')
    } finally {
      unavailable.mockRestore()
    }
  })

  it('keeps hidden rows private throughout a failed policy relaxation', async () => {
    seed()
    const store = createStore()
    await store.flushPendingOrThrowAsync()
    const producer = new WorkspaceRowsProducer({
      store,
      scan: async () => new Map(),
      join: () => ({
        worktrees: projectRepoWorktreeRows(
          { store, listFolderWorkspaces: () => [], readOnlyAdmission: true },
          store.getRepo('repo-a')!,
          {
            ok: true,
            worktrees: [
              {
                path: '/workspace/child',
                head: 'abc',
                branch: 'feature',
                isBare: false,
                isMainWorktree: false
              }
            ]
          },
          store.getAllWorktreeMeta()
        ),
        platformByRepoId: new Map(),
        gitRunById: new Map(),
        scannedRepoKeys: new Set(),
        unscannedRepoKeys: new Set()
      }),
      visible: (listing) => listing,
      onClientEvent: () => () => {}
    })
    await producer.ready()
    const parent = () =>
      Object.values(producer.snapshot()!.rows).find((row) => row.id === child)?.lineage
    expect(parent()).toBeNull()
    const write = vi
      .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
      .mockImplementationOnce(() => {
        expect(parent()).toBeNull()
        throw new Error('policy save failed')
      })
    try {
      await expect(
        store.updateSettingsAndFlush({ workspaceLineagePolicy: 'any-project' })
      ).rejects.toThrow('policy save failed')
    } finally {
      write.mockRestore()
    }
    expect(store.getSettings().workspaceLineagePolicy).toBe('same-project')
    expect(parent()).toBeNull()
  })

  it('saves the policy on the serving host before acknowledging the RPC', async () => {
    seed()
    const store = createStore()
    await store.flushPendingOrThrowAsync()
    await new RuntimeClientSettingsController(store).update({
      workspaceLineagePolicy: 'any-project'
    })
    expect(readPersistedState().settings.workspaceLineagePolicy).toBe('any-project')
  })

  it('invalidates a missing parent even when the only saved link is hidden', () => {
    seed()
    const store = createStore()
    const repo = store.getRepo('repo-b')!
    pruneLineageForMissingRepoWorktrees(store, repo, [
      { path: '/repos/b', head: 'abc', branch: 'main', isBare: false, isMainWorktree: true }
    ])
    expect(store.getWorktreeMeta(foreign)?.instanceId).toEqual(expect.any(String))
    expect(store.getWorktreeMeta(foreign)?.instanceId).not.toBe(foreign)
    expect(store.getWorktreeMeta(foreign)?.comment).toBe('original')
  })

  it('returns the persisted diagnostic on the newly created worktree', () => {
    seed({})
    const store = createStore()
    const created = { id: child, instanceId: child, hostId: 'local' as const, comment: 'original' }
    recordCreatedWorktreeLineage(store, created, {
      kind: 'none',
      warnings: [
        {
          code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
          message: 'Created as root',
          details: { taskId: 'task-a' }
        }
      ]
    })
    expect(created.comment).toBe('original\n\nCreated as root (taskId=task-a)')
    expect(store.getWorktreeMeta(child)?.comment).toBe(created.comment)
  })

  it('withholds every public graph form and restores the saved foreign edge on rollback', async () => {
    seed()
    const store = createStore()
    expect(store.getWorktreeLineage(child)).toBeUndefined()
    expect(store.getAllWorktreeLineage()).toEqual({})
    expect(store.getWorkspaceLineage(`worktree:${child}`)).toBeUndefined()
    expect(store.getAllWorkspaceLineage()).toEqual({})
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    expect(store.getWorktreeLineage(child)?.parentWorktreeId).toBe(foreign)
    await store.freezeWritesAsync()
    expect(readPersistedState().worktreeLineageById[child]).toEqual(edge(child, foreign))
  })

  it('rejects a foreign replacement before touching the saved relationship maps', async () => {
    seed({ [child]: edge(child, sibling) })
    const store = createStore()
    expect(() =>
      store.setWorktreeLineage(
        hostWorktreeTarget({ id: child, hostId: 'local' }),
        edge(child, foreign)
      )
    ).toThrow(expect.objectContaining({ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' }))
    expect(store.getWorktreeLineage(child)?.parentWorktreeId).toBe(sibling)
    expect(store.getWorkspaceLineage(`worktree:${child}`)?.parentWorkspaceKey).toBe(
      `worktree:${sibling}`
    )
  })

  it('keeps same-project nesting across different repository and setup IDs', () => {
    seed({})
    const store = createStore()
    expect(
      store
        .getProjectHostSetups()
        .filter((setup) => setup.projectId === 'github:example/project-a')
        .map((setup) => setup.id)
        .sort()
    ).toEqual(['repo-a', 'repo-c'])
    store.setWorktreeLineage(
      hostWorktreeTarget({ id: child, hostId: 'local' }),
      edge(child, sibling)
    )
    expect(store.getWorktreeLineage(child)?.parentWorktreeId).toBe(sibling)
  })

  it('does not replace a hidden saved parent with an allowed inferred parent', async () => {
    seed()
    const store = createStore()
    store.setWorktreeLineage(hostWorktreeTarget({ id: child, hostId: 'local' }), {
      ...edge(child, sibling),
      origin: 'orchestration',
      capture: { source: 'orchestration-context', confidence: 'inferred' }
    })
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    expect(store.getWorktreeLineage(child)?.parentWorktreeId).toBe(foreign)
    await store.freezeWritesAsync()
    expect(readPersistedState().worktreeLineageById[child]).toEqual(edge(child, foreign))
  })

  it.each([true, false])(
    'rejects a hidden cycle and preserves rollback (host stamped: %s)',
    (stamped) => {
      // Z(B) -> X(A) -> Y(B), request Y(B) -> Z(B).
      seed({ [foreign]: edge(foreign, child), [child]: edge(child, sibling) }, true)
      if (!stamped) {
        const state = readPersistedState()
        for (const meta of [
          ...Object.values(state.worktreeMeta),
          ...Object.values(state.worktreeMetaByIdentity ?? {})
        ]) {
          if (meta.instanceId === child) {
            delete meta.hostId
          }
        }
        writeDataFile(state)
      }
      const store = createStore()
      expect(() =>
        store.setWorktreeLineage(
          hostWorktreeTarget({ id: sibling, hostId: 'local' }),
          edge(sibling, foreign)
        )
      ).toThrow(expect.objectContaining({ code: 'LINEAGE_PARENT_CYCLE' }))
      store.updateSettings({ workspaceLineagePolicy: 'any-project' })
      expect(store.getWorktreeLineage(foreign)).toEqual(edge(foreign, child))
      expect(store.getWorktreeLineage(child)).toEqual(edge(child, sibling))
      expect(store.getWorktreeLineage(sibling)).toBeUndefined()
    }
  )

  it.each([foreign, sibling])('retains folder-defeated original records for %s', async (parent) => {
    seed({
      [child]: {
        ...edge(child, parent),
        origin: 'orchestration',
        capture: { source: 'orchestration-context', confidence: 'inferred' }
      }
    })
    const saved = readPersistedState()
    const saveProbe = 'repo-a::/workspace/save-probe'
    saved.worktreeMeta[saveProbe] = { ...saved.worktreeMeta[child], instanceId: saveProbe }
    saved.workspaceLineageByChildKey[`worktree:${child}`] = {
      childWorkspaceKey: `worktree:${child}`,
      childInstanceId: child,
      parentWorkspaceKey: 'folder:legacy-group',
      parentInstanceId: 'legacy-group',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
    writeDataFile(saved)
    const store = createStore()
    expect(store.getAllWorktreeLineage()).toEqual({})
    store.updateSettings({ workspaceLineagePolicy: 'any-project' })
    expect(store.getWorktreeLineage(child)).toBeUndefined()
    expect(store.getAllWorktreeLineage()).toEqual({})
    expect(store.getAllWorkspaceLineage()[`worktree:${child}`]).toEqual(
      saved.workspaceLineageByChildKey[`worktree:${child}`]
    )
    store.updateSettings({ workspaceLineagePolicy: 'same-project' })
    if (parent === sibling) {
      // The defeated child → sibling edge cannot turn sibling → child into a cycle.
      store.setWorktreeLineage(
        hostWorktreeTarget({ id: sibling, hostId: 'local' }),
        edge(sibling, child)
      )
      expect(store.getWorktreeLineage(sibling)?.parentWorktreeId).toBe(child)
    }
    // Dirty the actual lineage domains, not merely an unrelated settings row.
    store.setWorktreeLineage(
      hostWorktreeTarget({ id: saveProbe, hostId: 'local' }),
      edge(saveProbe, child)
    )
    await store.freezeWritesAsync()
    const after = readPersistedState()
    expect(after.worktreeLineageById[child]).toEqual(saved.worktreeLineageById[child])
    expect(after.workspaceLineageByChildKey[`worktree:${child}`]).toEqual(
      saved.workspaceLineageByChildKey[`worktree:${child}`]
    )
    const reloaded = createStore()
    reloaded.updateSettings({ workspaceLineagePolicy: 'any-project' })
    expect(reloaded.getWorktreeLineage(child)).toBeUndefined()
  })

  function folderFixture() {
    seed({})
    const saved = readPersistedState()
    const folder = {
      id: 'active',
      projectId: 'github:example/project-a',
      projectGroupId: 'group',
      name: 'active',
      folderPath: '/active',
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
    writeDataFile({ ...saved, folderWorkspaces: [folder] })
    const store = createStore()
    const controller = new RuntimeWorktreeLineageController({
      getStore: () => store,
      getDb: () => null,
      resolveWorkspace: async (selector) => {
        if (selector !== 'folder:active') {
          throw new Error('selector_ambiguous')
        }
        return { kind: 'folder', folder, hostId: 'local' }
      },
      showTerminal: async () => {
        throw new Error('no terminal')
      }
    })
    return { store, controller }
  }

  it.each(['explicit', 'active'] as const)(
    'keeps one created root on retry when policy changes during an %s folder checkout',
    async (selection) => {
      const { store, controller } = folderFixture()
      store.updateSettings({ workspaceLineagePolicy: 'any-project' })
      const request = {
        clientMutationId: 'late-policy-change',
        parentWorkspace: 'folder:active',
        ...(selection === 'active' ? { parentWorkspaceOrigin: 'manual' as const } : {})
      }
      const resolution = await controller.resolveCreate(
        request,
        'local',
        'github:example/project-b'
      )
      expect(resolution.kind).toBe('lineage')
      const ledger = new WorktreeCreateIdempotencyLedger()
      let checkouts = 0
      const create = async () => {
        const created = {
          id: foreign,
          hostId: 'local' as const,
          instanceId: foreign,
          comment: 'original'
        }
        checkouts++
        store.updateSettings({ workspaceLineagePolicy: 'same-project' })
        return { worktree: created, ...recordCreatedWorktreeLineage(store, created, resolution) }
      }
      try {
        const result = await ledger.run(worktreeCreateDedupeOptions(request), create)
        expect(result).toMatchObject({
          worktree: { id: foreign, instanceId: foreign },
          lineage: null,
          workspaceLineage: null,
          warnings: [
            {
              code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
              details: {
                parentWorkspaceKey: 'folder:active',
                explicitParent: selection === 'explicit'
              }
            }
          ]
        })
        expect(result.worktree.comment).toContain('original')
        expect(result.worktree.comment).toContain('folder:active')
        expect(store.getWorktreeMeta(foreign)?.comment).toBe(result.worktree.comment)
        expect(store.getWorkspaceLineage('worktree:repo-b::/workspace/parent')).toBeUndefined()
        expect(store.getWorktreeLineage(foreign)).toBeUndefined()
        const retry = worktreeCreateDedupeOptions({ ...request, clientMutationReplayOnly: true })
        await expect(ledger.run(retry, create)).resolves.toEqual(result)
        await expect(ledger.run(worktreeCreateDedupeOptions(request), create)).resolves.toEqual(
          result
        )
        expect(checkouts).toBe(1)
        const recheck = () =>
          assertExplicitParentBeforeCheckout(store, store.getRepo('repo-b')!, resolution)
        if (selection === 'explicit') {
          expect(recheck).toThrow(
            expect.objectContaining({ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' })
          )
        } else {
          expect(recheck).not.toThrow()
        }
      } finally {
        ledger.dispose()
      }
    }
  )

  it('keeps a confirmed folder, drops foreign or ambiguous active folders and refuses an explicit foreign pick', async () => {
    const { store, controller } = folderFixture()
    const active = { parentWorkspace: 'folder:active', parentWorkspaceOrigin: 'manual' } as const
    const other = 'github:example/project-b'
    const root = await controller.resolveCreate(active, 'local', other)
    expect(root).toMatchObject({
      kind: 'none',
      warnings: [
        {
          code: 'LINEAGE_PARENT_CONTEXT_CONFLICT',
          details: { parentWorkspaceKey: 'folder:active' }
        }
      ]
    })
    await expect(
      controller.resolveCreate({ parentWorkspace: 'folder:active' }, 'local', other)
    ).rejects.toMatchObject({ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' })
    const accepted = await controller.resolveCreate(active, 'local', 'github:example/project-a')
    recordCreatedWorktreeLineage(store, { id: child, instanceId: child, hostId: 'local' }, accepted)
    expect(store.getWorkspaceLineage(`worktree:${child}`)?.parentWorkspaceKey).toBe('folder:active')
    await expect(
      controller.resolveCreate({ ...active, parentWorkspace: 'folder:duplicate' }, 'local', other)
    ).resolves.toMatchObject({
      kind: 'none',
      warnings: [{ code: 'LINEAGE_PARENT_CONTEXT_MISSING' }]
    })
    const explicit = await controller.resolveCreate(
      { parentWorkspace: 'folder:active' },
      'local',
      'github:example/project-a'
    )
    const repo = store.getRepo('repo-a')!
    assertExplicitParentBeforeCheckout(store, repo, explicit)
    store.removeFolderWorkspace('active')
    expect(() => assertExplicitParentBeforeCheckout(store, repo, explicit)).toThrow(
      expect.objectContaining({ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' })
    )
    assertExplicitParentBeforeCheckout(store, repo, accepted)
    const afterRemoval = recordCreatedWorktreeLineage(
      store,
      { id: sibling, instanceId: sibling, hostId: 'local' },
      explicit
    )
    expect(afterRemoval).toMatchObject({
      workspaceLineage: null,
      warnings: [{ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT', details: { explicitParent: true } }]
    })
    expect(store.getWorkspaceLineage(`worktree:${sibling}`)).toBeUndefined()
  })
})
