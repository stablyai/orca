import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { composeWorktreeId } from '#shared/worktree/id'
import '../../../shared/worktree/identity'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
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

  it('removes only an unstamped bare row while preserving host-stamped aliases and newly stamped bare rows', () => {
    const remoteHostId = 'ssh:build-box' as const
    const seed = createStoreWithRepo()
    seed.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: remoteHostId }), {
      displayName: 'Remote feature'
    })
    seed.flush()
    const persisted = readDataFile()
    writeDataFile({
      ...persisted,
      worktreeMeta: {
        ...persisted.worktreeMeta,
        [worktreeId]: { displayName: 'Bare orphan' }
      }
    })

    const store = createStore()
    let preserved = false
    expect(
      store.removeUnhostedWorktreeMeta(worktreeId, {
        preserveHostQualifiedAliases: true,
        onPreserved: () => {
          preserved = true
        }
      })
    ).toBe(true)
    expect(preserved).toBe(true)
    expect(store.getWorktreeMeta(worktreeId)).toBeUndefined()
    expect(store.getWorktreeMetaForHost(worktreeId, remoteHostId)?.displayName).toBe(
      'Remote feature'
    )
    store.flush()
    const afterBareRemoval = readDataFile()
    expect(afterBareRemoval.worktreeMeta?.[worktreeId]).toBeUndefined()
    expect(
      afterBareRemoval.worktreeIdentityAliases?.[
        composeWorktreeHostIdentity(remoteHostId, worktreeId)
      ]
    ).toHaveLength(1)

    const stampedSeed = readDataFile()
    writeDataFile({
      ...stampedSeed,
      worktreeMeta: {
        ...stampedSeed.worktreeMeta,
        [worktreeId]: { displayName: 'Newly stamped', hostId: remoteHostId }
      }
    })

    const stampedStore = createStore()
    let stampedPreserved = false
    expect(
      stampedStore.removeUnhostedWorktreeMeta(worktreeId, {
        preserveHostQualifiedAliases: true,
        onPreserved: () => {
          stampedPreserved = true
        }
      })
    ).toBe(false)
    expect(stampedPreserved).toBe(true)
    expect(stampedStore.getWorktreeMetaForHost(worktreeId, remoteHostId)?.displayName).toBe(
      'Remote feature'
    )
    stampedStore.flush()
    expect(readDataFile().worktreeMeta?.[worktreeId]).toMatchObject({
      displayName: 'Newly stamped',
      hostId: remoteHostId
    })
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
