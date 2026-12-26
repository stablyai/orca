import { RuntimeWorktreeLineageController } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-controller'
import { recordCreatedWorktreeLineage } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import {
  closeTestStores,
  testState,
  createStore,
  makeRepo,
  writeDataFile,
  makeProject,
  readPersistedState
} from '../../persistence-test-harness'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'

describe('project-scoped persisted lineage', () => {
  const child = 'repo-a::/workspace/child'
  const foreign = 'repo-b::/workspace/parent'
  const sibling = 'repo-c::/workspace/sibling'
  const edge = (id: string, parent: string): WorktreeLineage => ({
    worktreeId: id,
    worktreeInstanceId: id,
    parentWorktreeId: parent,
    parentWorktreeInstanceId: parent,
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: 1
  })
  function seed(
    links: Record<string, WorktreeLineage> = { [child]: edge(child, foreign) },
    thirdInB = false
  ) {
    const defaults = getDefaultPersistedState(testState.dir)
    writeDataFile({
      ...defaults,
      repos: ['a', 'b', 'c'].map((id) =>
        makeRepo({
          id: `repo-${id}`,
          path: `/repos/${id}`,
          upstream: {
            owner: 'example',
            repo: id === 'b' || (id === 'c' && thirdInB) ? 'project-b' : 'project-a'
          }
        })
      ),
      projects: [
        makeProject({
          id: 'github:example/project-a',
          sourceRepoIds: thirdInB ? ['repo-a'] : ['repo-a', 'repo-c']
        }),
        makeProject({
          id: 'github:example/project-b',
          sourceRepoIds: thirdInB ? ['repo-b', 'repo-c'] : ['repo-b']
        })
      ],
      projectHostSetups: ['a', 'b', 'c'].map((id) => ({
        hostId: 'local',
        displayName: 'Project',
        setupState: 'ready',
        setupMethod: 'imported-existing-folder',
        createdAt: 1,
        updatedAt: 1,
        id: `repo-${id}`,
        repoId: `repo-${id}`,
        projectId:
          id === 'b' || (id === 'c' && thirdInB)
            ? 'github:example/project-b'
            : 'github:example/project-a',
        path: `/repos/${id}`
      })),
      worktreeMeta: Object.fromEntries(
        [
          [child, 'a'],
          [foreign, 'b'],
          [sibling, 'c']
        ].map(([id, repo]) => [
          id,
          {
            instanceId: id,
            hostId: 'local',
            projectId:
              repo === 'b' || (repo === 'c' && thirdInB)
                ? 'github:example/project-b'
                : 'github:example/project-a',
            projectHostSetupId: `repo-${repo}`,
            comment: 'original'
          }
        ])
      ),
      worktreeLineageById: links,
      workspaceLineageByChildKey: Object.fromEntries(
        Object.entries(links).map(([id, row]) => [
          `worktree:${id}`,
          {
            childWorkspaceKey: `worktree:${id}`,
            childInstanceId: id,
            parentWorkspaceKey: `worktree:${row.parentWorktreeId}`,
            parentInstanceId: row.parentWorktreeInstanceId,
            origin: row.origin,
            capture: row.capture,
            createdAt: row.createdAt
          }
        ])
      ),
      settings: { ...defaults.settings, workspaceLineagePolicy: 'same-project' }
    })
  }
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-lineage-'))
  })
  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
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

  it('rejects a cycle through hidden persisted edges and preserves rollback', () => {
    // Z(B) -> X(A) -> Y(B), request Y(B) -> Z(B).
    seed({ [foreign]: edge(foreign, child), [child]: edge(child, sibling) }, true)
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
  })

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

  it('keeps a confirmed folder, drops foreign or ambiguous active folders and refuses an explicit foreign pick', async () => {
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
    store.removeFolderWorkspace('active')
    const afterRemoval = recordCreatedWorktreeLineage(
      store,
      { id: sibling, instanceId: sibling, hostId: 'local' },
      explicit
    )
    expect(afterRemoval).toMatchObject({
      workspaceLineage: null,
      warnings: [{ code: 'LINEAGE_PARENT_CONTEXT_CONFLICT' }]
    })
    expect(store.getWorkspaceLineage(`worktree:${sibling}`)).toBeUndefined()
  })
})
