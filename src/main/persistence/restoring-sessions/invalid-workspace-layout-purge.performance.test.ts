// Perf contract: dropInvalidWorkspaces and worktrees:forgetRemovedForExecutionHost removed invalid
// workspaces one at a time, cloning and scanning the full session per key (39.1s freeze on an
// 11.9 MB / 3,925-worktree / 8-partition profile; Finding 1 on multiwindow).

import type { IpcMainInvokeEvent } from 'electron'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { DetectedWorktreeListResult } from '../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { getLocalWorktreeMetadataPruneInputsGeneration } from '../../workspaces/catalog/local-worktree-metadata-prune-gate'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { registerHostCatalogHandlers } from '../../ipc/worktrees/listing/register-host-catalog-handlers'
import type { ProfileStateAuthority } from '../loading-store/profile-writing/profile-state-authority'
import { Store } from '../loading-store/store'
import {
  dropInvalidWorkspaceLayoutsAtLoad,
  dropWorkspacesTheListingInvalidates
} from './invalid-workspace-layout-purge'
import type * as SessionOwnerFields from './session-owner-fields'

const cloneCounter = vi.hoisted(() => ({ clones: 0 }))

vi.mock('./session-owner-fields', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionOwnerFields>()
  return {
    ...actual,
    cloneWorkspaceSessionState: (session: WorkspaceSessionState) => {
      cloneCounter.clones += 1
      return actual.cloneWorkspaceSessionState(session)
    }
  }
})

let tempDir = ''
const openedStores: Store[] = []

afterEach(async () => {
  vi.useRealTimers()
  const stores = openedStores.splice(0)
  await Promise.all(stores.map((store) => store.freezeWritesAsync()))
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = ''
  }
})

function populateWorktreeSession(
  session: WorkspaceSessionState,
  worktreeId: string,
  index: number,
  padding: string
): void {
  const tabId = `tab-${index}`
  const leafId = `${index.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  const paneKey = `${tabId}:${leafId}`
  session.tabsByWorktree[worktreeId] = [
    {
      id: tabId,
      ptyId: `pty-${index}`,
      worktreeId,
      title: `Terminal ${index}`,
      defaultTitle: `Terminal ${index}`,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1_700_000_000_000 + index,
      startupCwd: `/workspaces/${worktreeId.replace('::', '/')}`
    }
  ]
  session.terminalLayoutsByTabId[tabId] = {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    expandedLeafId: null
  }
  session.unifiedTabs![worktreeId] = [
    {
      id: tabId,
      entityId: tabId,
      groupId: `group-${index}`,
      worktreeId,
      contentType: 'terminal',
      label: `Terminal ${index}`,
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1_700_000_000_000 + index
    }
  ]
  session.tabGroups![worktreeId] = [
    {
      id: `group-${index}`,
      worktreeId,
      activeTabId: tabId,
      tabOrder: [tabId]
    }
  ]
  session.openFilesByWorktree![worktreeId] = [
    {
      filePath: `/workspaces/${index}/src/index.ts`,
      relativePath: 'src/index.ts',
      worktreeId,
      language: 'typescript',
      dirtyDraftContent: padding
    }
  ]
  ;(session.lastVisitedAtByWorktreeId ??= {})[worktreeId] = 1_700_000_000_000 + index
  ;(session.terminalPtyIncarnationsByPaneKey ??= {})[paneKey] = `inc-${index}`
}

function makeWorktreeMeta(displayName: string, hostId: ExecutionHostId): WorktreeMeta {
  return {
    displayName,
    hostId,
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

function createEmptySession(): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: {},
    tabGroups: {},
    openFilesByWorktree: {},
    lastVisitedAtByWorktreeId: {},
    terminalPtyIncarnationsByPaneKey: {}
  }
}

/** Build a profile matching the 3,925-worktree, 366-repo, 8-partition (~11.9 MB local + ~4.9 MB remote) scale. */
function buildLargeProfileState(options: {
  localWorktrees: number
  invalidLocalInTargetRepo: number
  repoCount: number
  sshHostCount: number
  runtimeHostCount: number
  remoteWorktreesPerHost: number
  invalidPerSshHostInTargetRepo: number
  unregisteredLocalWorktrees?: number
}): {
  state: PersistedState
  targetRepoId: string
  survivingTargetWorktreeId: string
  invalidLocalIds: string[]
  invalidSshIdsByHost: Map<ExecutionHostId, string[]>
  pairedHostIds: ExecutionHostId[]
} {
  const state = getDefaultPersistedState('/tmp/orca-perf')
  const repos: Repo[] = []
  const targetRepoId = 'repo-0'
  for (let r = 0; r < options.repoCount; r++) {
    repos.push({
      id: `repo-${r}`,
      path: `/repos/repo-${r}`,
      displayName: `Repo ${r}`,
      badgeColor: '#000000',
      addedAt: 1
    })
  }
  state.repos = repos

  // ~2 KB padding per worktree brings 3,925 worktrees to ~11.9 MB serialized JSON.
  const localPadding = 'x'.repeat(2_000)
  const remotePadding = 'y'.repeat(1_800)
  const localSession = createEmptySession()

  const survivingTargetWorktreeId = `${targetRepoId}::/wt/target-keep`
  populateWorktreeSession(localSession, survivingTargetWorktreeId, 0, localPadding)

  const invalidLocalIds: string[] = []
  let idx = 1
  for (let i = 0; i < options.invalidLocalInTargetRepo; i++) {
    const id = `${targetRepoId}::/wt/stale-local-${i}`
    invalidLocalIds.push(id)
    populateWorktreeSession(localSession, id, idx++, localPadding)
  }

  for (let i = 0; i < (options.unregisteredLocalWorktrees ?? 0); i++) {
    const id = `removed-repo-${i % 10}::/wt/unregistered-${i}`
    populateWorktreeSession(localSession, id, idx++, localPadding)
  }

  while (idx < options.localWorktrees) {
    const repoIdx = 1 + (idx % (options.repoCount - 1))
    const id = `repo-${repoIdx}::/wt/live-${idx}`
    populateWorktreeSession(localSession, id, idx++, localPadding)
  }
  state.workspaceSession = localSession

  const partitions: Record<string, WorkspaceSessionState> = {}
  const invalidSshIdsByHost = new Map<ExecutionHostId, string[]>()
  for (let h = 0; h < options.sshHostCount; h++) {
    const hostId: ExecutionHostId = `ssh:host-${h}`
    const session = createEmptySession()
    const invalidIds: string[] = []
    for (let i = 0; i < options.invalidPerSshHostInTargetRepo; i++) {
      const id = `${targetRepoId}::/wt/stale-ssh-${h}-${i}`
      invalidIds.push(id)
      populateWorktreeSession(session, id, idx++, remotePadding)
    }
    invalidSshIdsByHost.set(hostId, invalidIds)
    for (let i = options.invalidPerSshHostInTargetRepo; i < options.remoteWorktreesPerHost; i++) {
      const repoIdx = 1 + (idx % (options.repoCount - 1))
      const id = `repo-${repoIdx}::/wt/ssh-${h}-${i}`
      populateWorktreeSession(session, id, idx++, remotePadding)
    }
    partitions[hostId] = session
  }

  const pairedHostIds: ExecutionHostId[] = []
  for (let h = 0; h < options.runtimeHostCount; h++) {
    const hostId: ExecutionHostId = `runtime:peer-${h}`
    pairedHostIds.push(hostId)
    const session = createEmptySession()
    // Paired-host workspaces must survive local scans untouched.
    populateWorktreeSession(session, `${targetRepoId}::/wt/paired-${h}`, idx++, remotePadding)
    for (let i = 1; i < options.remoteWorktreesPerHost; i++) {
      const repoIdx = 1 + (idx % (options.repoCount - 1))
      const id = `repo-${repoIdx}::/wt/runtime-${h}-${i}`
      populateWorktreeSession(session, id, idx++, remotePadding)
    }
    partitions[hostId] = session
  }

  state.workspaceSessionsByHostId = partitions
  return {
    state,
    targetRepoId,
    survivingTargetWorktreeId,
    invalidLocalIds,
    invalidSshIdsByHost,
    pairedHostIds
  }
}

function createInMemoryStore(state: PersistedState): Store {
  tempDir = mkdtempSync(join(tmpdir(), 'orca-purge-perf-'))
  installFakeAppEnvironment({ getPath: () => tempDir })
  const authority: ProfileStateAuthority = {
    readSerializedState: () => undefined,
    writeSerializedState: () => {}
  }
  const store = new Store({
    dataFile: join(tempDir, 'orca-state.json'),
    profileStateAuthority: authority,
    initialAuthorityState: {
      authority,
      takeParsedState: () => state
    },
    skipLayoutOwnerLoadRepairs: true
  })
  openedStores.push(store)
  return store
}

describe('invalid-workspace-layout-purge performance contract', () => {
  it('batches invalid workspace removal per partition at 3,925-worktree / 8-partition scale', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const built = buildLargeProfileState({
      localWorktrees: 3_925,
      invalidLocalInTargetRepo: 380,
      repoCount: 366,
      sshHostCount: 5,
      runtimeHostCount: 2,
      remoteWorktreesPerHost: 250,
      invalidPerSshHostInTargetRepo: 10
    })

    const store = createInMemoryStore(built.state)

    const sessionWritesByHost = new Map<string, number>()
    store.onWorkspaceSessionWritten((hostId) => {
      const key = hostId ?? 'all'
      sessionWritesByHost.set(key, (sessionWritesByHost.get(key) ?? 0) + 1)
    })

    cloneCounter.clones = 0
    const pruneGenBefore = getLocalWorktreeMetadataPruneInputsGeneration(built.targetRepoId)

    const authoritativeScan: DetectedWorktreeListResult = {
      repoId: built.targetRepoId,
      repoKind: 'git',
      authoritative: true,
      source: 'git',
      catalogVersion: { epoch: '1', sequence: 1 },
      worktrees: [
        {
          id: built.survivingTargetWorktreeId,
          repoId: built.targetRepoId,
          path: '/wt/target-keep',
          head: 'abc123',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true,
          displayName: 'target-keep',
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          ownership: 'orca-managed',
          selectedCheckout: false,
          visible: true
        }
      ]
    }

    dropWorkspacesTheListingInvalidates(store, authoritativeScan)

    const pruneGenDelta =
      getLocalWorktreeMetadataPruneInputsGeneration(built.targetRepoId) - pruneGenBefore
    const totalSessionWrites = [...sessionWritesByHost.values()].reduce((a, b) => a + b, 0)

    // 1 local + 5 ssh partitions affected: switch-on avoids full structuredClone via copy-on-write (0 clones vs 6).
    expect(cloneCounter.clones).toBe(ORCA_LAYOUT_OWNER_IS_MAIN ? 0 : 6)
    expect(pruneGenDelta).toBe(6)
    expect(totalSessionWrites).toBe(6)

    // Correctness: all invalid local and SSH worktrees removed; surviving and paired-host worktrees kept.
    const localAfter = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    expect(localAfter.tabsByWorktree[built.survivingTargetWorktreeId]).toBeDefined()
    for (const id of built.invalidLocalIds) {
      expect(localAfter.tabsByWorktree[id]).toBeUndefined()
    }
    for (const [hostId, invalidIds] of built.invalidSshIdsByHost) {
      const sshAfter = store.getWorkspaceSession(hostId)
      for (const id of invalidIds) {
        expect(sshAfter.tabsByWorktree[id]).toBeUndefined()
      }
    }
    for (const hostId of built.pairedHostIds) {
      const pairedAfter = store.getWorkspaceSession(hostId)
      expect(
        Object.keys(pairedAfter.tabsByWorktree).some((key) =>
          key.startsWith(`${built.targetRepoId}::`)
        )
      ).toBe(true)
    }
  })

  it('batches unregistered-repo layout purge at load across partitions', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const built = buildLargeProfileState({
      localWorktrees: 3_925,
      invalidLocalInTargetRepo: 0,
      repoCount: 366,
      sshHostCount: 5,
      runtimeHostCount: 2,
      remoteWorktreesPerHost: 250,
      invalidPerSshHostInTargetRepo: 0
    })
    // Register the store first, then inject unregistered-repo keys into local + 2 SSH partitions
    // (simulating keys left for dropInvalidWorkspaceLayoutsAtLoad).
    const store = createInMemoryStore(built.state)
    const localSession = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    const unregisteredLocal: string[] = []
    for (let i = 0; i < 380; i++) {
      const id = `unregistered-repo::/wt/gone-${i}`
      unregisteredLocal.push(id)
      populateWorktreeSession(localSession, id, 100_000 + i, 'z'.repeat(200))
    }
    const sshHost0: ExecutionHostId = 'ssh:host-0'
    const sshSession0 = store.getWorkspaceSession(sshHost0)
    const unregisteredSsh: string[] = []
    for (let i = 0; i < 20; i++) {
      const id = `unregistered-repo::/wt/ssh-gone-${i}`
      unregisteredSsh.push(id)
      populateWorktreeSession(sshSession0, id, 200_000 + i, 'z'.repeat(200))
    }

    let sessionWrites = 0
    store.onWorkspaceSessionWritten(() => {
      sessionWrites += 1
    })
    cloneCounter.clones = 0
    const pruneGenBefore = getLocalWorktreeMetadataPruneInputsGeneration(built.targetRepoId)

    dropInvalidWorkspaceLayoutsAtLoad(store, built.state)

    const pruneGenDelta =
      getLocalWorktreeMetadataPruneInputsGeneration(built.targetRepoId) - pruneGenBefore

    // 1 local + 1 ssh partition affected: switch-on avoids full structuredClone via copy-on-write (0 clones vs 2).
    expect(cloneCounter.clones).toBe(ORCA_LAYOUT_OWNER_IS_MAIN ? 0 : 2)
    expect(pruneGenDelta).toBe(2)
    expect(sessionWrites).toBe(2)
    const localAfter = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    for (const id of unregisteredLocal) {
      expect(localAfter.tabsByWorktree[id]).toBeUndefined()
    }
    const sshAfter = store.getWorkspaceSession(sshHost0)
    for (const id of unregisteredSsh) {
      expect(sshAfter.tabsByWorktree[id]).toBeUndefined()
    }
  })

  it('batches worktrees:forgetRemovedForExecutionHost across partitions at 3,925-worktree scale', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const sshHostId: ExecutionHostId = 'ssh:host-0'
    const sshRepoId = 'ssh-repo-0'
    const built = buildLargeProfileState({
      localWorktrees: 3_925,
      invalidLocalInTargetRepo: 0,
      repoCount: 366,
      sshHostCount: 5,
      runtimeHostCount: 2,
      remoteWorktreesPerHost: 250,
      invalidPerSshHostInTargetRepo: 0
    })
    built.state.repos.push({
      id: sshRepoId,
      path: '/remote/ssh-repo-0',
      displayName: 'SSH Repo 0',
      badgeColor: '#000000',
      addedAt: 1,
      connectionId: 'host-0',
      executionHostId: sshHostId
    })
    const removedIds: string[] = []
    const sshSession = built.state.workspaceSessionsByHostId![sshHostId]!
    const survivingSshId = `${sshRepoId}::/remote/wt/keep`
    populateWorktreeSession(sshSession, survivingSshId, 300_000, 'y'.repeat(1_800))
    built.state.worktreeMeta[survivingSshId] = makeWorktreeMeta('keep', sshHostId)
    for (let i = 0; i < 100; i++) {
      const id = `${sshRepoId}::/remote/wt/gone-${i}`
      removedIds.push(id)
      populateWorktreeSession(sshSession, id, 300_001 + i, 'y'.repeat(1_800))
      built.state.worktreeMeta[id] = makeWorktreeMeta(`gone-${i}`, sshHostId)
    }

    const store = createInMemoryStore(built.state)
    const handlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
    registerHostCatalogHandlers(
      { store },
      {
        handle: (channel, handler) => {
          handlers.set(channel, handler)
        }
      }
    )
    const forgetHandler = handlers.get('worktrees:forgetRemovedForExecutionHost')!

    let sessionWrites = 0
    store.onWorkspaceSessionWritten(() => {
      sessionWrites += 1
    })
    cloneCounter.clones = 0
    const pruneGenBefore = getLocalWorktreeMetadataPruneInputsGeneration(sshRepoId)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktrees:forgetRemovedForExecutionHost ignores the IPC invoke event parameter.
    const ipcEvent = {} as IpcMainInvokeEvent
    const result = forgetHandler(ipcEvent, {
      repoId: sshRepoId,
      executionHostId: sshHostId,
      worktreeIds: removedIds
    })

    const pruneGenDelta = getLocalWorktreeMetadataPruneInputsGeneration(sshRepoId) - pruneGenBefore

    expect(result).toEqual({ forgottenWorktreeIds: removedIds })
    // Switch-on avoids cloning, skips untouched local partition, and saves metadata with narrow domains.
    expect(cloneCounter.clones).toBe(ORCA_LAYOUT_OWNER_IS_MAIN ? 0 : 2)
    expect(sessionWrites).toBe(ORCA_LAYOUT_OWNER_IS_MAIN ? 1 : 3)
    expect(pruneGenDelta).toBe(ORCA_LAYOUT_OWNER_IS_MAIN ? 2 : 3)
    const sshAfter = store.getWorkspaceSession(sshHostId)
    expect(sshAfter.tabsByWorktree[survivingSshId]).toBeDefined()
    for (const id of removedIds) {
      expect(sshAfter.tabsByWorktree[id]).toBeUndefined()
      expect(store.getWorktreeMeta(id)).toBeUndefined()
    }
  })
})
