import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { composeWorktreeId } from '#shared/worktree/id'
import '#shared/worktree/identity'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '#shared/worktree/host-qualified-identity'
import { git } from '../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import type { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createStore,
  makeRepo,
  readDataFile,
  testState,
  writeDataFile
} from '../../persistence/persistence-test-harness'
import { removeWorktreeMetaRow } from '../../persistence/host-qualified-worktree-meta'
import { recreateArchivedCheckout } from '../../runtime/workspaces/archive/workspace-archive-checkout'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../runtime/workspaces/catalog/workspace-selector-candidates'
import { resolveRuntimeWorktreeRemovalTarget } from '../../runtime/workspaces/removal/runtime-worktree-removal-target'
import { removeOrphanOrFolderWorktree } from '../../runtime/workspaces/removal/workspace-registration-removal'
import { WorkspaceRemovalPart } from '../../runtime/workspaces/removal/workspace-removal-part'

describe('host-qualified worktree metadata', () => {
  const worktreeId = 'repo-1::/workspace/feature'

  // Register the repo so load-time orphan cleanup retains its metadata.
  const createStoreWithRepo = (): Store => {
    const store = createStore()
    store.addRepo(makeRepo({ id: 'repo-1', path: '/workspace' }))
    return store
  }

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-worktree-identity-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })
  it('reloads host-specific metadata without collapsing it to the legacy locator', () => {
    const store = createStoreWithRepo()
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'local' }), {
      displayName: 'Local feature'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'ssh:build-box' }), {
      displayName: 'Remote feature'
    })
    store.flush()

    const reloaded = createStore()
    expect(reloaded.getWorktreeMetaForHost(worktreeId, 'local')?.displayName).toBe('Local feature')
    expect(reloaded.getWorktreeMetaForHost(worktreeId, 'ssh:build-box')?.displayName).toBe(
      'Remote feature'
    )
  })

  it('resumes an archive restore after reopening the store only in the original directory', async () => {
    const root = realpathSync(testState.dir)
    const repo = makeRepo({ path: join(root, 'repo') })
    git(root, ['init', '-q', '-b', 'main', repo.path])
    git(repo.path, ['commit', '--allow-empty', '-qm', 'initial'])
    git(repo.path, ['branch', 'topic'])

    const path = join(root, 'topic')
    const id = composeWorktreeId(repo.id, path)
    const store = createStore()
    store.addRepo(repo)
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), {
      isArchived: true,
      archivedCheckout: { branch: 'topic', archivedAt: 1, restoreGuard: 'vacant' }
    })
    const restore = (profile: Store) => recreateArchivedCheckout(profile, repo, id, path, 'topic')
    await restore(store)
    const restarted = createStore()
    await restore(restarted)

    // Keep the same clean Git checkout and marker so only the directory identity changes.
    const original = join(root, 'original')
    renameSync(path, original)
    mkdirSync(path)
    renameSync(join(original, '.git'), join(path, '.git'))
    await expect(restore(restarted)).rejects.toThrow(/could not verify the checkout/)
  })

  it('removes only the selected host metadata when locators collide', () => {
    const store = createStore()
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'local' }), {
      displayName: 'Local feature'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'ssh:build-box' }), {
      displayName: 'Remote feature'
    })

    store.removeWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'ssh:build-box' }))

    expect(store.getWorktreeMetaForHost(worktreeId, 'local')?.displayName).toBe('Local feature')
    expect(store.getWorktreeMetaForHost(worktreeId, 'ssh:build-box')).toBeUndefined()
    store.flush()
    expect(Object.keys(readDataFile().worktreeMetaByIdentity ?? {})).toHaveLength(1)
  })

  it('forgets the selected orphan without removing its SSH twin or the checkout', async () => {
    const store = createStore()
    const path = join(testState.dir, 'checkout')
    mkdirSync(path)
    const id = composeWorktreeId('repo-1', path)
    store.addRepo(makeRepo({ id: 'repo-1', path: '/remote/repo', connectionId: 'build-box' }))
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'ssh:build-box' }), {
      displayName: 'SSH checkout'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), {
      displayName: 'Local orphan'
    })
    const notFound = (): never => {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
    const target = await resolveRuntimeWorktreeRemovalTarget({
      selector: `id:${id}`,
      store,
      requiredHostId: 'local',
      rowDeps: notFound,
      validateSelector: () => id,
      matchWorktree: notFound,
      resolveWorktree: notFound
    })
    const removal = new WorkspaceRemovalPart(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: No live session or tab is attached to this fixture.
      {
        host: { inputs: {} },
        tabs: { acceptedWindowSnapshots: new Map(), mobileSessionTabsByWorktree: new Map() }
      } as never
    )
    await removeOrphanOrFolderWorktree({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the orphan removal ports are exercised.
      runtime: {
        parts: {
          host: { getLocalProvider: () => null },
          commands: { acquireFileWatcherRemoval: async () => ({ finish: async () => {} }) },
          workspaces: { clearOptimisticReconcileToken: () => {} },
          catalog: {
            invalidateResolvedWorktreeCache: () => {},
            invalidateWorktreeScanCacheForRepo: () => {}
          },
          events: { notifyWorktreesChanged: () => {} }
        }
      } as never,
      removal,
      store,
      removalTarget: target,
      cleanupHostId: 'local',
      approvedArchiveHash: undefined,
      archive: { runHooks: false, allowFailedArchiveHook: false }
    })
    expect(store.peekWorktreeMetaForHost(id, 'local')).toBeUndefined()
    expect(store.peekWorktreeMetaForHost(id, 'ssh:build-box')?.displayName).toBe('SSH checkout')
    expect(existsSync(path)).toBe(true)
  })

  it('drops every host identity row once each host removes its copy', () => {
    const store = createStore()
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'local' }), {
      displayName: 'Local feature'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'ssh:build-box' }), {
      displayName: 'Remote feature'
    })

    expect(store.removeUnhostedWorktreeMeta(worktreeId)).toBe(false)
    removeWorktreeMetaRow(store, worktreeId, undefined)
    expect(store.getWorktreeMetaForHost(worktreeId, 'ssh:build-box')?.displayName).toBe(
      'Remote feature'
    )
    store.removeWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'ssh:build-box' }))

    store.flush()
    const persisted = readDataFile()
    expect(persisted.worktreeMetaByIdentity ?? {}).toEqual({})
    expect(persisted.worktreeIdentityAliases ?? {}).toEqual({})
  })

  it('repairs a missing canonical instance id while re-adopting an SSH target', () => {
    const oldHostId = 'ssh:old-target' as const
    const newHostId = 'ssh:new-target' as const
    const seed = createStoreWithRepo()
    seed.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: oldHostId }), {
      displayName: 'Remote feature'
    })
    seed.flush()
    const persisted = readDataFile()
    const oldAlias = composeWorktreeHostIdentity(oldHostId, worktreeId)
    const oldKey = persisted.worktreeIdentityAliases?.[oldAlias]?.[0]
    expect(oldKey).toBeTruthy()
    delete persisted.worktreeMetaByIdentity?.[oldKey!]?.instanceId
    writeDataFile(persisted)

    const store = createStore()
    store.parts.sshTargets.reassignSshTargetId('old-target', 'new-target')
    store.flush()

    const repaired = readDataFile()
    const newAlias = composeWorktreeHostIdentity(newHostId, worktreeId)
    const newKey = repaired.worktreeIdentityAliases?.[newAlias]?.[0]
    expect(repaired.worktreeIdentityAliases?.[oldAlias]).toBeUndefined()
    expect(newKey).toBeTruthy()
    expect(repaired.worktreeMetaByIdentity?.[newKey!]).toMatchObject({
      displayName: 'Remote feature',
      hostId: newHostId,
      instanceId: expect.any(String)
    })
    expect(repaired.worktreeMetaByIdentity?.[oldKey!]).toBeUndefined()
  })

  it('preserves source metadata when the re-adoption destination is divergent', () => {
    const oldHostId = 'ssh:old-target' as const
    const newHostId = 'ssh:new-target' as const
    const store = createStore()
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: oldHostId }), {
      displayName: 'Source feature'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: newHostId }), {
      displayName: 'Destination feature'
    })

    store.parts.sshTargets.reassignSshTargetId('old-target', 'new-target')

    expect(store.getWorktreeMetaForHost(worktreeId, oldHostId)?.displayName).toBe('Source feature')
    expect(store.getWorktreeMetaForHost(worktreeId, newHostId)?.displayName).toBe(
      'Destination feature'
    )
    expect(store.getWorktreeMeta(worktreeId)?.hostId).toBe(oldHostId)
    store.flush()
    const persisted = readDataFile()
    expect(
      persisted.worktreeIdentityAliases?.[composeWorktreeHostIdentity(oldHostId, worktreeId)]
    ).toHaveLength(1)
    expect(
      persisted.worktreeIdentityAliases?.[composeWorktreeHostIdentity(newHostId, worktreeId)]
    ).toHaveLength(1)
  })
})
