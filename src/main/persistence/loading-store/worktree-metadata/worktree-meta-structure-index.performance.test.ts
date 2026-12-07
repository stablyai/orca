// Perf contract (PR #59757): startup and worktree-list refreshes scanned the entire profile's
// worktreeMeta, worktreeIdentityAliases, and every WorkspaceSessionState partition once per repo
// (O(repos * total_worktrees)). Fails if the per-repo/per-host indexes or session owner caches are removed.

import { describe, expect, it } from 'vitest'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getAllWorktreeMetaForHost } from './worktree-host-meta-projection'
import {
  trackIndexedWorktreeIdentityAliasesRecord,
  trackIndexedWorktreeMetaRecord
} from './worktree-meta-structure-index'
import { captureNativeLocalWorktreeMetadataScanExpectation } from '../../tracking-repos/local-worktree-metadata-scan-expectation'
import { selectProbeableLocalWorktreeMetadataCandidates } from '../../tracking-repos/missing-local-worktree-metadata-pruning'
import {
  selectLocalWorktreeSessionOwnersForRepo,
  selectRemovableLocalWorktreeSessionOwners
} from '../../tracking-repos/missing-local-worktree-session-pruning'

const REPO_COUNT = 80
const WORKTREES_PER_REPO = 6
const TOTAL_WORKTREES = REPO_COUNT * WORKTREES_PER_REPO

function countRecordAccesses<T extends Record<string, unknown>>(
  target: T
): { proxy: T; readonly ownKeys: number; readonly gets: number } {
  const counts = { ownKeys: 0, gets: 0 }
  const proxy = new Proxy(target, {
    ownKeys(obj) {
      counts.ownKeys += 1
      return Reflect.ownKeys(obj)
    },
    get(obj, prop, receiver) {
      if (typeof prop === 'string') {
        counts.gets += 1
      }
      return Reflect.get(obj, prop, receiver)
    }
  })
  return {
    proxy,
    get ownKeys() {
      return counts.ownKeys
    },
    get gets() {
      return counts.gets
    }
  }
}

function makeBaseMeta(displayName: string, hostId: 'local' | 'ssh:box-1'): WorktreeMeta {
  return {
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    hostId
  }
}

function makeFleetState() {
  const repos: Repo[] = []
  const rawWorktreeMeta: Record<string, WorktreeMeta> = {}
  const rawAliases: Record<string, string[]> = {}
  const worktreeMetaByIdentity: Record<string, WorktreeMeta> = {}
  const rawLocalTabs: WorkspaceSessionState['tabsByWorktree'] = {}
  const rawLocalOpenFiles: NonNullable<WorkspaceSessionState['openFilesByWorktree']> = {}
  const rawRemoteTabs: WorkspaceSessionState['tabsByWorktree'] = {}

  for (let r = 0; r < REPO_COUNT; r++) {
    const repoId = `repo-${r}`
    repos.push({
      id: repoId,
      path: `/fleet/${repoId}`,
      displayName: repoId,
      badgeColor: '#fff',
      addedAt: 1
    })
    for (let w = 0; w < WORKTREES_PER_REPO; w++) {
      const wtId = `${repoId}::/fleet/${repoId}/wt-${w}`
      const localKey = `wt2:local:${repoId}-${w}`
      const remoteKey = `wt2:ssh%3Abox-1:${repoId}-${w}`
      const localMeta = makeBaseMeta(`${repoId}-local-${w}`, 'local')
      const remoteMeta = makeBaseMeta(`${repoId}-remote-${w}`, 'ssh:box-1')
      rawWorktreeMeta[wtId] = localMeta
      worktreeMetaByIdentity[localKey] = localMeta
      worktreeMetaByIdentity[remoteKey] = remoteMeta
      rawAliases[`local|${wtId}`] = [localKey]
      rawAliases[`ssh:box-1|${wtId}`] = [remoteKey]
      if (w === 0) {
        rawLocalTabs[wtId] = []
        rawRemoteTabs[wtId] = []
      }
      if (w === 1) {
        rawLocalOpenFiles[wtId] = []
      }
    }
    // Session-only worktree exercises draftedCandidateKeys across every repo.
    rawLocalTabs[`${repoId}::/fleet/${repoId}/session-only`] = []
  }

  const worktreeMeta = countRecordAccesses(rawWorktreeMeta)
  const aliases = countRecordAccesses(rawAliases)
  const localTabs = countRecordAccesses(rawLocalTabs)
  const localOpenFiles = countRecordAccesses(rawLocalOpenFiles)
  const remoteTabs = countRecordAccesses(rawRemoteTabs)

  trackIndexedWorktreeMetaRecord(worktreeMeta.proxy)
  trackIndexedWorktreeIdentityAliasesRecord(aliases.proxy)

  const state: PersistedState = {
    ...getDefaultPersistedState('/fleet'),
    repos,
    worktreeMeta: worktreeMeta.proxy,
    worktreeMetaByIdentity,
    worktreeIdentityAliases: aliases.proxy,
    workspaceSession: {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: localTabs.proxy,
      openFilesByWorktree: localOpenFiles.proxy
    },
    workspaceSessionsByHostId: {
      'ssh:box-1': {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: remoteTabs.proxy
      }
    }
  }

  return { state, repos, worktreeMeta, aliases, localTabs, localOpenFiles, remoteTabs }
}

describe('worktree-meta-structure-index perf contract (PR #59757)', () => {
  it('scans worktreeMeta and aliases once across all per-repo host metadata queries instead of once per repo', () => {
    const { state, repos, worktreeMeta, aliases } = makeFleetState()

    let localProjectedCount = 0
    let remoteProjectedCount = 0
    for (const repo of repos) {
      localProjectedCount += Object.keys(
        getAllWorktreeMetaForHost({ state }, 'local', repo.id)
      ).length
      remoteProjectedCount += Object.keys(
        getAllWorktreeMetaForHost({ state }, 'ssh:box-1', repo.id)
      ).length
    }

    expect(localProjectedCount).toBe(TOTAL_WORKTREES)
    expect(remoteProjectedCount).toBe(TOTAL_WORKTREES)
    // One index build across 160 per-repo calls (unindexed would enumerate both maps 160 times).
    expect(worktreeMeta.ownKeys).toBe(1)
    expect(aliases.ownKeys).toBe(1)
    // Only the matching repo's worktrees are read per call (each key read once for local and once for remote).
    expect(worktreeMeta.gets).toBe(TOTAL_WORKTREES * 2)
  })

  it('scans metadata, aliases, and session partitions once across all per-repo prune scans', () => {
    const { state, repos, worktreeMeta, aliases, localTabs, localOpenFiles, remoteTabs } =
      makeFleetState()

    let totalScanEntries = 0
    let totalRemovableSessionOwners = 0
    for (const repo of repos) {
      const scan = captureNativeLocalWorktreeMetadataScanExpectation(state, repo)
      totalScanEntries += scan.metadata.length
      selectProbeableLocalWorktreeMetadataCandidates(state, scan, 'linux')
      const localOwners = selectLocalWorktreeSessionOwnersForRepo(
        state.workspaceSession,
        repo.id,
        'linux'
      )
      totalRemovableSessionOwners += selectRemovableLocalWorktreeSessionOwners(
        state,
        repo.id,
        localOwners,
        'linux'
      ).length
    }

    expect(totalScanEntries).toBe(TOTAL_WORKTREES)
    expect(totalRemovableSessionOwners).toBe(REPO_COUNT)
    // Metadata/alias indexes build once across all 80 repos; without indexes each enumerates O(repos) times.
    expect(worktreeMeta.ownKeys).toBe(1)
    expect(aliases.ownKeys).toBe(1)
    // Local session tabs are scanned once by session-worktree-ownership-index and once by localSessionOwnersByRepoCache.
    expect(localTabs.ownKeys).toBe(2)
    // Local openFiles are scanned once by session-worktree-ownership-index, once by localSessionOwnersByRepoCache, and once by draftedWorktreeIdsCache.
    expect(localOpenFiles.ownKeys).toBe(3)
    // Remote partition tabs are scanned once across all 80 repos.
    expect(remoteTabs.ownKeys).toBe(1)
  })
})
