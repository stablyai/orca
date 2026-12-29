import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import {
  WorktreeSet,
  WorktreeShow
} from '../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  commitOrcadMigrationDestination,
  stageOrcadMigrationDestination
} from '../../../managed-server/migration/cutover/orcad-migration-cutover-coordinator'
import { fakeOrcadMigrationDestination } from '../../../managed-server/migration/cutover/testing/orcad-migration-destination-fake'
import { Store } from '../../../persistence/loading-store/store'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { fenceOrcadMigrationSource } from '../../../ssh/migration-source/orcad-migration-source-fence'
import { SshTargetOrcadClaims } from '../../../ssh/targets/ssh-target-orcad-claims'
import { OrcaRuntimeService } from '../../orca-runtime'
import { WORKTREE_SET_METHOD } from '../../rpc/methods/workspaces/worktree-set-method'
import { WORKTREE_SHOW_METHOD } from '../../rpc/methods/workspaces/worktree-show-method'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import { loadWslMoveFence } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { wslMoveCutoverFixture } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { filterVisibleOrcadWorktrees, visibleOrcadFolderCatalogOf } from './runtime-visible-catalog'

const SSH_TARGET: SshTarget = {
  id: 'ssh-prod',
  label: 'Production',
  host: 'prod.example.com',
  port: 22,
  username: 'deploy',
  generation: 2
}
const SSH_HOST = toSshExecutionHostId(SSH_TARGET.id)
const SHARED_ID = 'repo-shared::/srv/app'

const tempDirs: string[] = []
let savedEnv: AppEnvironment | null | undefined

afterEach(async () => {
  await closeTestStores()
  if (savedEnv !== undefined && savedEnv !== null) {
    const emptyDir = mkdtempSync(join(tmpdir(), 'orca-reset-fence-'))
    loadWslMoveFence(emptyDir)
    rmSync(emptyDir, { recursive: true, force: true })
    setAppEnvironment(savedEnv)
  }
  savedEnv = undefined
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function installTempUserData(userDataPath: string): void {
  if (savedEnv === undefined) {
    savedEnv = hasAppEnvironment() ? getAppEnvironment() : null
  }
  const base = savedEnv
  setAppEnvironment({
    getPath: (name) => (name === 'userData' ? userDataPath : (base?.getPath(name) ?? userDataPath)),
    getAppPath: () => base?.getAppPath() ?? userDataPath,
    getVersion: () => base?.getVersion() ?? '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
}

function makeWorktree(
  id: string,
  hostId: ExecutionHostId,
  overrides: Pick<
    Partial<ResolvedWorktree>,
    'instanceId' | 'branch' | 'displayName' | 'path' | 'repoId'
  > = {}
): ResolvedWorktree {
  const path = overrides.path ?? id.slice(id.indexOf('::') + 2)
  const repoId = overrides.repoId ?? id.slice(0, id.indexOf('::'))
  return {
    id,
    instanceId: overrides.instanceId ?? `${hostId}:${id}`,
    repoId,
    hostId,
    path,
    head: 'abc123',
    branch: overrides.branch ?? 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    displayName: overrides.displayName ?? 'app-feature',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: {
      path,
      head: 'abc123',
      branch: overrides.branch ?? 'refs/heads/feature',
      isBare: false,
      isMainWorktree: false
    }
  }
}

class TestRuntime extends OrcaRuntimeService {
  rows: ResolvedWorktree[] = []
  freshCache = false
  scopedHit: ResolvedWorktree | null = null
  onListResolvedWorktrees?: () => Promise<void> | void

  constructor(store: Store) {
    super(store)
    vi.spyOn(this.parts.catalog.worktreeCatalog, 'isFresh').mockImplementation(
      () => this.freshCache
    )
    vi.spyOn(this.parts.catalog.worktreeCatalog, 'resolveScopedId').mockImplementation(
      async () => this.scopedHit
    )
    vi.spyOn(this.parts.catalog, 'listResolvedWorktrees').mockImplementation(async () => {
      await this.onListResolvedWorktrees?.()
      return this.rows
    })
    vi.spyOn(this.parts.host, 'openAgentSessionRecordStore').mockResolvedValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only exercises workspaceAttentionReads.
      {
        workspaceAttentionReads: async () => []
      } as unknown as Awaited<ReturnType<typeof this.parts.host.openAgentSessionRecordStore>>
    )
  }

  async warmCache(rows: ResolvedWorktree[]): Promise<void> {
    this.rows = rows
    this.freshCache = true
    await this.parts.catalog.resolvedWorktrees.getSnapshot(
      async () => ({ worktrees: rows, platformByRepoId: new Map() }),
      60_000,
      0
    )
  }
}

async function seedOrcadSource(commitNow = true) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-hidden-orcad-'))
  tempDirs.push(userDataPath)
  installTempUserData(userDataPath)
  const store = createSqliteTestStore(Store, { dataFile: join(userDataPath, 'orca-data.json') })
  store.parts.sshTargets.addSshTarget(SSH_TARGET)
  const sshRepo: Repo = {
    id: 'repo-shared',
    path: '/srv/app',
    displayName: 'app',
    badgeColor: '#000000',
    addedAt: 0,
    connectionId: SSH_TARGET.id
  }
  store.addRepo(sshRepo)
  const group = store.createProjectGroup({
    name: 'Remote group',
    parentPath: '/srv',
    connectionId: SSH_TARGET.id,
    createdFrom: 'manual'
  })
  const hiddenFolder = store.createFolderWorkspace({
    projectGroupId: group.id,
    name: 'hidden-folder',
    folderPath: '/srv/folder-a'
  })
  const commitCutover = async () => {
    const claims = new SshTargetOrcadClaims(store)
    const fenced = await fenceOrcadMigrationSource({
      userDataPath,
      store,
      claims,
      targetId: SSH_TARGET.id,
      destinationEnvironmentId: 'env-dest',
      destinationName: 'Dest server',
      terminalProof: { verdict: 'exited', provenPtyIds: [] }
    })
    if (fenced.outcome !== 'fenced') {
      throw new Error(`expected fenced outcome, got ${fenced.outcome}`)
    }
    const destination = fakeOrcadMigrationDestination()
    const context = { userDataPath, store, claims, destination }
    await stageOrcadMigrationDestination(context, fenced.cutover.migrationId)
    await commitOrcadMigrationDestination(context, fenced.cutover.migrationId)
  }
  if (commitNow) {
    await commitCutover()
  }
  const runtime = new TestRuntime(store)
  return { userDataPath, store, runtime, hiddenFolder, commitCutover }
}

async function seedCommittedOrcadSource() {
  return seedOrcadSource(true)
}

const rpcCtx = (runtime: TestRuntime) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.show/set read only runtime in this test.
  ({ runtime }) as unknown as Parameters<typeof WORKTREE_SHOW_METHOD.handler>[1]

describe('worktree.show and worktree.set hide retained orcad sources', () => {
  it('hides retained SSH worktree and folder rows matching worktree.list', async () => {
    const { store, runtime, hiddenFolder } = await seedCommittedOrcadSource()
    runtime.rows = [makeWorktree(SHARED_ID, SSH_HOST)]

    expect((await runtime.parts.catalog.listManagedWorktrees()).worktrees).toEqual([])

    for (const selector of [
      `id:${SHARED_ID}`,
      SHARED_ID,
      'name:app-feature',
      'path:/srv/app',
      'branch:feature',
      `folder:${hiddenFolder.id}`
    ]) {
      await expect(
        WORKTREE_SHOW_METHOD.handler(WorktreeShow.parse({ worktree: selector }), rpcCtx(runtime))
      ).rejects.toThrow('selector_not_found')
      await expect(
        WORKTREE_SET_METHOD.handler(
          WorktreeSet.parse({ worktree: selector, workspaceStatus: 'in-review' }),
          rpcCtx(runtime)
        )
      ).rejects.toThrow('selector_not_found')
    }

    expect(readWorktreeMetaForHost(store, SHARED_ID, SSH_HOST)?.workspaceStatus).toBeUndefined()
    expect(store.getFolderWorkspace(hiddenFolder.id)?.isUnread).toBe(false)

    // A hidden retained SSH folder must not be attachable as parent or shadow a visible worktree.
    const visibleRepo: Repo = {
      id: 'repo-local',
      path: '/local/app',
      displayName: 'local-app',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    store.addRepo(visibleRepo)
    const localId = 'repo-local::/local/app'
    runtime.rows = [
      makeWorktree(SHARED_ID, SSH_HOST),
      makeWorktree(localId, LOCAL_EXECUTION_HOST_ID, { displayName: 'hidden-folder' })
    ]
    await expect(
      WORKTREE_SET_METHOD.handler(
        WorktreeSet.parse({
          worktree: `id:${localId}`,
          parentWorktree: `folder:${hiddenFolder.id}`
        }),
        rpcCtx(runtime)
      )
    ).rejects.toThrow('Parent selector was not found.')
    expect(store.getWorkspaceLineage?.(`worktree:${localId}`)).toBeUndefined()

    const shownByName = await WORKTREE_SHOW_METHOD.handler(
      WorktreeShow.parse({ worktree: 'name:hidden-folder', matchFolderWorkspaces: true }),
      rpcCtx(runtime)
    )
    expect(shownByName.worktree.id).toBe(localId)
  })

  it('resolves and updates only the visible twin when ids, names, paths, or folder ids collide', async () => {
    const { store, runtime, hiddenFolder } = await seedCommittedOrcadSource()
    const visibleRepo: Repo = {
      id: 'repo-shared',
      path: '/srv/app',
      displayName: 'app',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    store.addRepo(visibleRepo)
    const localGroup = store.createProjectGroup({
      name: 'Local group',
      parentPath: '/local',
      createdFrom: 'manual'
    })
    const uniqueVisibleFolder = store.createFolderWorkspace({
      projectGroupId: localGroup.id,
      name: 'unique-visible-folder',
      folderPath: '/local/folder-unique'
    })
    const dupVisibleFolder = store.createFolderWorkspace({
      projectGroupId: localGroup.id,
      name: 'visible-folder',
      folderPath: '/local/folder-a'
    })
    dupVisibleFolder.id = hiddenFolder.id

    const hiddenRow = makeWorktree(SHARED_ID, SSH_HOST, { instanceId: 'ssh-inst' })
    const visibleRow = makeWorktree(SHARED_ID, LOCAL_EXECUTION_HOST_ID, {
      instanceId: 'local-inst'
    })
    runtime.rows = [hiddenRow, visibleRow]
    runtime.freshCache = false
    runtime.scopedHit = hiddenRow
    const coldShown = await WORKTREE_SHOW_METHOD.handler(
      WorktreeShow.parse({ worktree: `id:${SHARED_ID}` }),
      rpcCtx(runtime)
    )
    expect(coldShown.worktree.hostId).toBe(LOCAL_EXECUTION_HOST_ID)

    await runtime.warmCache([hiddenRow, visibleRow])
    store.setWorktreeMeta(hostWorktreeTarget({ id: SHARED_ID, hostId: SSH_HOST }), {
      workspaceStatus: 'todo'
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: SHARED_ID, hostId: LOCAL_EXECUTION_HOST_ID }), {
      workspaceStatus: 'done'
    })

    for (const selector of [`id:${SHARED_ID}`, 'name:app-feature', 'path:/srv/app']) {
      const shown = await WORKTREE_SHOW_METHOD.handler(
        WorktreeShow.parse({ worktree: selector }),
        rpcCtx(runtime)
      )
      expect(shown.worktree.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
    }

    const updated = await WORKTREE_SET_METHOD.handler(
      WorktreeSet.parse({ worktree: 'name:app-feature', workspaceStatus: 'in-review' }),
      rpcCtx(runtime)
    )
    expect(updated.worktree.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(
      readWorktreeMetaForHost(store, SHARED_ID, LOCAL_EXECUTION_HOST_ID)?.workspaceStatus
    ).toBe('in-review')
    expect(readWorktreeMetaForHost(store, SHARED_ID, SSH_HOST)?.workspaceStatus).toBe('todo')

    const uniqueFolderUpdated = await WORKTREE_SET_METHOD.handler(
      WorktreeSet.parse({ worktree: `folder:${uniqueVisibleFolder.id}`, isUnread: true }),
      rpcCtx(runtime)
    )
    expect(uniqueFolderUpdated.worktree.isUnread).toBe(true)
    expect(store.getFolderWorkspace(uniqueVisibleFolder.id)?.isUnread).toBe(true)
    expect(store.getFolderWorkspace(hiddenFolder.id)?.isUnread).toBe(false)

    // Duplicate folder.id: read-only show selects the visible copy, while set refuses to mutate by id.
    const dupShown = await WORKTREE_SHOW_METHOD.handler(
      WorktreeShow.parse({ worktree: `folder:${hiddenFolder.id}` }),
      rpcCtx(runtime)
    )
    expect(dupShown.worktree.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
    await expect(
      WORKTREE_SET_METHOD.handler(
        WorktreeSet.parse({ worktree: `folder:${hiddenFolder.id}`, isUnread: true }),
        rpcCtx(runtime)
      )
    ).rejects.toThrow('belongs to 2 folder workspaces')
    expect(
      store
        .getFolderWorkspaces()
        .filter((folder) => folder.id === hiddenFolder.id)
        .every((folder) => folder.isUnread === false)
    ).toBe(true)
  })

  it('keeps internal selectors unfiltered and leaves WSL-moved rows untouched', async () => {
    const { userDataPath, store, runtime, hiddenFolder } = await seedCommittedOrcadSource()
    const hiddenRow = makeWorktree(SHARED_ID, SSH_HOST)
    runtime.rows = [hiddenRow]
    expect((await runtime.parts.catalog.showManagedWorktree(`id:${SHARED_ID}`)).hostId).toBe(
      SSH_HOST
    )

    const wslRepo: Repo = {
      id: 'repo-wsl',
      path: '/home/dev/repo-wsl',
      displayName: 'wsl',
      badgeColor: '#000000',
      addedAt: 2,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    store.addRepo(wslRepo)
    const localGroup = store.createProjectGroup({
      name: 'WSL group',
      parentPath: '/home/dev',
      createdFrom: 'manual'
    })
    const wslFolder = store.createFolderWorkspace({
      projectGroupId: localGroup.id,
      name: 'wsl-folder',
      folderPath: '/home/dev/wsl-folder'
    })
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture(
        'move-1',
        'destination-committed',
        {},
        { repoIds: ['repo-wsl'], folderWorkspaceIds: [wslFolder.id] }
      )
    )
    loadWslMoveFence(userDataPath)
    const wslRow = makeWorktree('repo-wsl::/home/dev/repo-wsl', LOCAL_EXECUTION_HOST_ID)
    expect(filterVisibleOrcadWorktrees(store, [hiddenRow, wslRow])).toEqual([wslRow])
    const visibleFolderIds = visibleOrcadFolderCatalogOf(store).folderWorkspaces.map((f) => f.id)
    expect(visibleFolderIds).toContain(wslFolder.id)
    expect(visibleFolderIds).not.toContain(hiddenFolder.id)
  })

  it('acknowledges attention on the visible twin and rechecks visibility after cutover awaits', async () => {
    const { store, runtime, hiddenFolder, commitCutover } = await seedOrcadSource(false)
    const visibleRepo: Repo = {
      id: 'repo-shared',
      path: '/srv/app',
      displayName: 'app',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    store.addRepo(visibleRepo)
    const sshRow = makeWorktree(SHARED_ID, SSH_HOST, {
      instanceId: 'ssh-inst',
      displayName: 'ssh-only-child'
    })
    const localRow = makeWorktree(SHARED_ID, LOCAL_EXECUTION_HOST_ID, {
      instanceId: 'local-inst',
      displayName: 'app-feature'
    })
    const localParentRepo: Repo = {
      id: 'repo-parent',
      path: '/local/parent',
      displayName: 'parent',
      badgeColor: '#000000',
      addedAt: 2,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    store.addRepo(localParentRepo)
    const localParentRow = makeWorktree('repo-parent::/local/parent', LOCAL_EXECUTION_HOST_ID, {
      instanceId: 'parent-inst',
      displayName: 'local-parent'
    })
    runtime.rows = [sshRow, localRow, localParentRow]

    // Cutover commits during resolveParent await: child becomes hidden before any write.
    let listCalls = 0
    runtime.onListResolvedWorktrees = async () => {
      listCalls += 1
      if (listCalls === 2) {
        await commitCutover()
      }
    }
    await expect(
      WORKTREE_SET_METHOD.handler(
        WorktreeSet.parse({
          worktree: 'name:ssh-only-child',
          workspaceStatus: 'in-review',
          parentWorktree: 'name:local-parent'
        }),
        rpcCtx(runtime)
      )
    ).rejects.toThrow('selector_not_found')
    expect(readWorktreeMetaForHost(store, SHARED_ID, SSH_HOST)?.workspaceStatus).toBeUndefined()
    expect(store.getWorktreeLineage?.(SHARED_ID)).toBeUndefined()

    // Now committed: attention acknowledgement on a colliding name must target the visible twin.
    runtime.onListResolvedWorktrees = undefined
    const sharedNameSsh = makeWorktree(SHARED_ID, SSH_HOST, {
      instanceId: 'ssh-inst',
      displayName: 'app-feature'
    })
    await runtime.warmCache([sharedNameSsh, localRow])
    const ackSpy = vi
      .spyOn(runtime.parts.events, 'acknowledgeOwnerAttention')
      .mockImplementation(() => {})
    await WORKTREE_SET_METHOD.handler(
      WorktreeSet.parse({
        worktree: 'name:app-feature',
        isUnread: false,
        acknowledgeAttention: true
      }),
      rpcCtx(runtime)
    )
    expect(ackSpy).toHaveBeenCalledTimes(1)
    expect(ackSpy.mock.calls[0]?.[0]?.worktree).toMatchObject({
      workspaceId: SHARED_ID,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    // Hidden folder:<id> must not acknowledge attention; duplicate folder.id parent must be refused.
    const localGroup = store.createProjectGroup({
      name: 'Local group',
      parentPath: '/local',
      createdFrom: 'manual'
    })
    const dupFolder = store.createFolderWorkspace({
      projectGroupId: localGroup.id,
      name: 'dup-parent-folder',
      folderPath: '/local/dup-parent'
    })
    ackSpy.mockClear()
    await expect(
      WORKTREE_SET_METHOD.handler(
        WorktreeSet.parse({
          worktree: `folder:${hiddenFolder.id}`,
          isUnread: false,
          acknowledgeAttention: true
        }),
        rpcCtx(runtime)
      )
    ).rejects.toThrow('selector_not_found')
    expect(ackSpy).not.toHaveBeenCalled()
    dupFolder.id = hiddenFolder.id
    await expect(
      WORKTREE_SET_METHOD.handler(
        WorktreeSet.parse({
          worktree: `id:${localRow.id}`,
          parentWorktree: `folder:${hiddenFolder.id}`
        }),
        rpcCtx(runtime)
      )
    ).rejects.toThrow('belongs to 2 folder workspaces')
    expect(store.getWorkspaceLineage?.(`worktree:${localRow.id}`)).toBeUndefined()

    // Post-await folder cutover in resolveWorkspaceCandidate must not return a newly-hidden folder.
    const second = await seedOrcadSource(false)
    second.runtime.rows = []
    second.runtime.onListResolvedWorktrees = async () => {
      await second.commitCutover()
    }
    await expect(
      WORKTREE_SHOW_METHOD.handler(
        WorktreeShow.parse({ worktree: 'name:hidden-folder', matchFolderWorkspaces: true }),
        rpcCtx(second.runtime)
      )
    ).rejects.toThrow('selector_not_found')
  })

  it('threads excludeHiddenOrcadSources through pushTarget branch enrichment and colliding id attention acknowledgement', async () => {
    const { store, runtime } = await seedCommittedOrcadSource()
    const localRepoPath = mkdtempSync(join(tmpdir(), 'orca-hidden-orcad-repo-'))
    tempDirs.push(localRepoPath)
    execFileSync('git', ['init', '-b', 'visible-branch'], { cwd: localRepoPath })

    const visibleRepo: Repo = {
      id: 'repo-shared',
      path: localRepoPath,
      displayName: 'app',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    store.addRepo(visibleRepo)
    const collidingId = `repo-shared::${localRepoPath}`
    const hiddenRow = makeWorktree(collidingId, SSH_HOST, {
      instanceId: 'ssh-inst',
      branch: 'refs/heads/hidden-branch'
    })
    const visibleRow = makeWorktree(collidingId, LOCAL_EXECUTION_HOST_ID, {
      instanceId: 'local-inst',
      branch: 'refs/heads/visible-branch'
    })

    // Cold cache with scopedHit pointing to the hidden row: attention ack must still target local.
    runtime.rows = [hiddenRow, visibleRow]
    runtime.freshCache = false
    runtime.scopedHit = hiddenRow
    const ackSpy = vi
      .spyOn(runtime.parts.events, 'acknowledgeOwnerAttention')
      .mockImplementation(() => {})
    await WORKTREE_SET_METHOD.handler(
      WorktreeSet.parse({
        worktree: `id:${collidingId}`,
        isUnread: false,
        acknowledgeAttention: true
      }),
      rpcCtx(runtime)
    )
    expect(ackSpy).toHaveBeenCalledTimes(1)
    expect(ackSpy.mock.calls[0]?.[0]?.worktree).toMatchObject({
      workspaceId: collidingId,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    // Warm cache: colliding id must acknowledge local and enrich pushTarget.localBranchName from local repo.
    ackSpy.mockClear()
    await runtime.warmCache([hiddenRow, visibleRow])
    await WORKTREE_SET_METHOD.handler(
      WorktreeSet.parse({
        worktree: `id:${collidingId}`,
        isUnread: false,
        acknowledgeAttention: true,
        pushTarget: {
          remoteName: 'origin',
          branchName: 'visible-branch'
        }
      }),
      rpcCtx(runtime)
    )
    expect(ackSpy).toHaveBeenCalledTimes(1)
    expect(ackSpy.mock.calls[0]?.[0]?.worktree).toMatchObject({
      workspaceId: collidingId,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(
      readWorktreeMetaForHost(store, collidingId, LOCAL_EXECUTION_HOST_ID)?.pushTarget
    ).toMatchObject({
      remoteName: 'origin',
      branchName: 'visible-branch',
      localBranchName: 'visible-branch'
    })
    expect(readWorktreeMetaForHost(store, collidingId, SSH_HOST)?.pushTarget).toBeUndefined()
  })

  it('rejects a folder parent that becomes hidden during readStoreInstallationId with takeBotOwnership', async () => {
    const { store, runtime, hiddenFolder, commitCutover } = await seedOrcadSource(false)
    const localRepo: Repo = {
      id: 'repo-local',
      path: '/local/app',
      displayName: 'local-app',
      badgeColor: '#000000',
      addedAt: 1,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
    store.addRepo(localRepo)
    const localId = 'repo-local::/local/app'
    runtime.rows = [makeWorktree(localId, LOCAL_EXECUTION_HOST_ID, { instanceId: 'local-inst' })]

    const readSpy = vi
      .spyOn(runtime.parts.projects.worktreeLineage, 'readStoreInstallationId')
      .mockImplementation(async () => {
        await commitCutover()
        return 'inst-local'
      })
    const setFolderParentSpy = vi.spyOn(store, 'setFolderParentLineage')

    await expect(
      WORKTREE_SET_METHOD.handler(
        WorktreeSet.parse({
          worktree: `id:${localId}`,
          workspaceStatus: 'in-review',
          parentWorktree: `folder:${hiddenFolder.id}`,
          takeBotOwnership: true
        }),
        rpcCtx(runtime)
      )
    ).rejects.toThrow('Parent selector was not found.')

    expect(readSpy).toHaveBeenCalledTimes(1)
    expect(setFolderParentSpy).not.toHaveBeenCalled()
    expect(store.getWorkspaceLineage?.(`worktree:${localId}`)).toBeUndefined()
    expect(
      readWorktreeMetaForHost(store, localId, LOCAL_EXECUTION_HOST_ID)?.workspaceStatus
    ).toBeUndefined()
  })
})
