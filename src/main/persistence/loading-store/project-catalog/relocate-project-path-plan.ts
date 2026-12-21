import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { rebasePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  workspaceSessionPartitionHostId,
  workspaceSessionPartitionIdsForHost
} from '../../../../shared/workspace-session/workspace-session-partition-owner'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  hostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'
import {
  getRepoMainWorktreeId,
  rewriteWorktreeIdPath,
  splitWorktreeIdForFilesystem
} from '../../../../shared/worktree/id'
import { windowsDriveSeparatorKey } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  hasWorktreeIdentityMigrationCollision,
  worktreeIdentityMigrationTouchesOtherHostSessions
} from '../../tracking-repos/worktree-identity-migration'
import { ownsRawIdBucket } from '../workspace-lineage/metadata-lineage-operations'
import { isIdentityStampWorktreeMeta } from '../worktree-metadata/worktree-meta-write-normalization'

export type RelocatedWorktreePair = {
  oldId: string
  newId: string
}

function collectSessionWorktreeIds(
  session: WorkspaceSessionState | undefined,
  out: Set<string>
): void {
  if (!session) {
    return
  }
  const keyedMaps = [
    session.tabsByWorktree,
    session.openFilesByWorktree,
    session.activeFileIdByWorktree,
    session.browserTabsByWorktree,
    session.clientHostedBrowserPagesByWorktree,
    session.activeBrowserTabIdByWorktree,
    session.activeTabTypeByWorktree,
    session.activeTabIdByWorktree,
    session.unifiedTabs,
    session.tabGroups,
    session.tabGroupLayouts,
    session.activeGroupIdByWorktree,
    session.lastVisitedAtByWorktreeId,
    session.defaultTerminalTabsAppliedByWorktreeId
  ]
  for (const map of keyedMaps) {
    if (!map) {
      continue
    }
    for (const key of Object.keys(map)) {
      out.add(normalizeWorkspaceSessionKeyToWorkspaceId(key))
    }
  }
  const rowRecords = [
    session.sleepingAgentSessionsByPaneKey,
    session.terminalSurfaceTombstonesByPaneKey,
    session.closedTerminalTabTombstonesByTabId,
    session.closedTerminalPanesByPaneKey
  ]
  for (const record of rowRecords) {
    if (!record) {
      continue
    }
    for (const row of Object.values(record)) {
      if (row?.worktreeId) {
        out.add(row.worktreeId)
      }
    }
  }
}

function collectCandidateWorktreeIds(state: PersistedState, hostId: ExecutionHostId): Set<string> {
  const candidates = new Set<string>()
  for (const [id, meta] of Object.entries(state.worktreeMeta)) {
    if (!meta?.hostId || meta.hostId === hostId) {
      candidates.add(id)
    }
  }
  for (const alias of Object.keys(state.worktreeIdentityAliases ?? {})) {
    if (getExecutionHostIdFromWorktreeHostIdentity(alias) === hostId) {
      candidates.add(getWorktreeIdFromHostIdentity(alias))
    }
  }
  for (const id of Object.keys(state.worktreeLineageById)) {
    candidates.add(id)
  }
  const ownedHosts = new Set<ExecutionHostId>(workspaceSessionPartitionIdsForHost(hostId))
  if (ownedHosts.has(LOCAL_EXECUTION_HOST_ID)) {
    collectSessionWorktreeIds(state.workspaceSession, candidates)
  }
  for (const [partition, session] of Object.entries(state.workspaceSessionsByHostId ?? {})) {
    if (ownedHosts.has(workspaceSessionPartitionHostId(partition))) {
      collectSessionWorktreeIds(session, candidates)
    }
  }
  for (const map of Object.values(state.mobileClientTabSelectionsByDeviceId ?? {})) {
    for (const id of Object.keys(map)) {
      candidates.add(id)
    }
  }
  const uiMaps = [
    state.ui?.explorerDisplayRootByWorktree,
    state.ui?.gitGraphFiltersByWorktree,
    state.ui?.showDotfilesByWorktree,
    state.ui?.notificationsMutedByWorktree
  ]
  for (const map of uiMaps) {
    if (!map) {
      continue
    }
    for (const id of Object.keys(map)) {
      candidates.add(id)
    }
  }
  return candidates
}

function rebaseWorktreeIdForRepo(
  repo: Pick<Repo, 'id' | 'kind' | 'folderUpgradeGitRootPath'>,
  oldId: string,
  oldRoot: string,
  newRoot: string
): string | null {
  const parsed = splitWorktreeIdForFilesystem(oldId)
  if (!parsed || parsed.repoId !== repo.id) {
    return null
  }
  const rebasedPath = rebasePathInsideRoot(parsed.worktreePath, oldRoot, newRoot)
  if (!rebasedPath) {
    return null
  }
  const rewritten = rewriteWorktreeIdPath(oldId, () => rebasedPath)
  const formatted =
    isFolderRepo(repo) || repo.folderUpgradeGitRootPath
      ? rewritten
      : windowsDriveSeparatorKey(rewritten)
  return formatted === oldId ? null : formatted
}

export function planRelocatedWorktreePairs(
  state: PersistedState,
  currentRepo: Repo,
  nextRepo: Repo,
  hostId: ExecutionHostId
): RelocatedWorktreePair[] {
  const pairsByOldId = new Map<string, string>()
  const oldMainId = getRepoMainWorktreeId(currentRepo)
  const newMainId = getRepoMainWorktreeId(nextRepo)
  if (oldMainId !== newMainId) {
    pairsByOldId.set(oldMainId, newMainId)
  }
  for (const oldId of collectCandidateWorktreeIds(state, hostId)) {
    if (pairsByOldId.has(oldId)) {
      continue
    }
    const newId = rebaseWorktreeIdForRepo(nextRepo, oldId, currentRepo.path, nextRepo.path)
    if (newId) {
      pairsByOldId.set(oldId, newId)
    }
  }
  return [...pairsByOldId.entries()].map(([oldId, newId]) => ({ oldId, newId }))
}

export function assertNoRelocationCollisions(
  state: PersistedState,
  pairs: readonly RelocatedWorktreePair[],
  hostId: ExecutionHostId
): void {
  const sourceIds = new Set(pairs.map((pair) => pair.oldId))
  const seenDestinations = new Set<string>()
  for (const { oldId, newId } of pairs) {
    if (sourceIds.has(newId) || seenDestinations.has(newId)) {
      throw new Error(`Cannot relocate project: conflicting workspace destination ${newId}.`)
    }
    seenDestinations.add(newId)
    const sourceTarget = hostWorktreeTarget({ id: oldId, hostId })
    const destinationTarget = hostWorktreeTarget({ id: newId, hostId })
    if (!ownsRawIdBucket(state, sourceTarget) || !ownsRawIdBucket(state, destinationTarget)) {
      throw new Error(`Cannot relocate project: workspace ${newId} belongs to another host.`)
    }
    const destinationAlias = composeWorktreeHostIdentity(hostId, newId)
    const aliasKeys = state.worktreeIdentityAliases?.[destinationAlias] ?? []
    const destinationMeta = [
      state.worktreeMeta[newId],
      ...aliasKeys.map((key) => state.worktreeMetaByIdentity?.[key])
    ]
    if (destinationMeta.some((meta) => meta && !isIdentityStampWorktreeMeta(meta))) {
      throw new Error(`Cannot relocate project: destination workspace already has saved metadata.`)
    }
    if (hasWorktreeIdentityMigrationCollision(state, oldId, newId)) {
      throw new Error(`Cannot relocate project: destination workspace already has saved state.`)
    }
    if (worktreeIdentityMigrationTouchesOtherHostSessions(state, oldId, newId, hostId)) {
      throw new Error(
        `Cannot relocate project: another host session references workspace ${oldId}.`
      )
    }
  }
}
