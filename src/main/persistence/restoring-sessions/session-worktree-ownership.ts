import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import { worktreeRetentionIdComparisonKey } from '../../workspaces/catalog/worktree-retention-path-comparison'
import {
  getOrBuildSessionWorktreeOwnersCache,
  matchPersistedSessionWorktreeOwners,
  matchSessionWorktreeOwners
} from './session-worktree-ownership-index'

type WorkspaceSessionWorktreeReferenceKind =
  | 'none'
  | 'direct'
  | 'owner-keyed'
  | 'owner-keyed-row-arrays'
  | 'owner-keyed-browser-row-arrays'
  | 'worktree-id-array'
  | 'row-record'
  | 'row-arrays'
  | 'browser-row-arrays'

/** Classify every persisted session field for worktree ownership tracking. */
export const WORKSPACE_SESSION_WORKTREE_REFERENCE_KIND = {
  activeRepoId: 'none',
  activeWorkspaceKey: 'direct',
  activeWorkspaceExecutionHostId: 'none',
  activeWorktreeId: 'direct',
  activeTabId: 'none',
  tabsByWorktree: 'owner-keyed-row-arrays',
  terminalLayoutsByTabId: 'none',
  localOnlyScrollbackByTabId: 'none',
  activeWorktreeIdsOnShutdown: 'worktree-id-array',
  openFilesByWorktree: 'owner-keyed-row-arrays',
  activeFileIdByWorktree: 'owner-keyed',
  markdownFrontmatterVisible: 'none',
  browserTabsByWorktree: 'owner-keyed-browser-row-arrays',
  browserPagesByWorkspace: 'browser-row-arrays',
  activeBrowserTabIdByWorktree: 'owner-keyed',
  clientHostedBrowserPagesByWorktree: 'owner-keyed',
  clientHostedBrowserCloseIntentsByEnvironment: 'row-arrays',
  pairedTerminalTabCloseIntentsByEnvironment: 'row-arrays',
  activeTabTypeByWorktree: 'owner-keyed',
  browserUrlHistory: 'none',
  workspaceDocHistory: 'none',
  activeTabIdByWorktree: 'owner-keyed',
  unifiedTabs: 'owner-keyed-row-arrays',
  tabGroups: 'owner-keyed-row-arrays',
  tabGroupLayouts: 'owner-keyed',
  activeGroupIdByWorktree: 'owner-keyed',
  activeConnectionIdsAtShutdown: 'none',
  remoteSessionIdsByTabId: 'none',
  desktopRelayOwnerByTabId: 'none',
  desktopRelayAdoptionVersion: 'none',
  lastVisitedAtByWorktreeId: 'owner-keyed',
  tabListChangedAtByWorktree: 'owner-keyed',
  defaultTerminalTabsAppliedByWorktreeId: 'owner-keyed',
  sleepingAgentSessionsByPaneKey: 'row-record',
  terminalPtyIncarnationsByPaneKey: 'none',
  terminalTopologyRevisionByRepoId: 'none',
  terminalSurfaceTombstonesByPaneKey: 'row-record',
  closedTerminalTabTombstonesByTabId: 'row-record',
  closedTerminalPanesByPaneKey: 'row-record',
  pendingParkedScrollbackByPaneKey: 'none'
} as const satisfies Record<keyof WorkspaceSessionState, WorkspaceSessionWorktreeReferenceKind>

type WorktreeRow = { worktreeId?: string | null }
type BrowserWorktreeRow = WorktreeRow & {
  docLocation?: { worktreeId?: string | null } | null
}

export type WorktreeOwnerCandidateCollector = Readonly<{
  owners: Set<string>
  addOwner: (ownerKey: string | null | undefined) => void
}>

export function getPersistedWorktreeOwnerId(ownerKey: string | null | undefined): string | null {
  if (!ownerKey) {
    return null
  }
  if (isWorktreeHostIdentity(ownerKey)) {
    return getWorktreeIdFromHostIdentity(ownerKey) || null
  }
  const scope = parseWorkspaceKey(ownerKey)
  if (scope?.type === 'folder') {
    return null
  }
  return scope?.type === 'worktree' ? scope.worktreeId : ownerKey
}

export function createWorktreeOwnerCandidateCollector(
  candidateIds: ReadonlySet<string>,
  platform: NodeJS.Platform = process.platform,
  owners: Set<string> = new Set<string>()
): WorktreeOwnerCandidateCollector {
  if (candidateIds.size === 0) {
    return {
      owners,
      addOwner: () => {}
    }
  }
  const candidateIdsByComparisonKey = new Map<string, string[]>()
  for (const candidateId of candidateIds) {
    const comparisonKey = worktreeRetentionIdComparisonKey(candidateId, platform)
    if (!comparisonKey) {
      continue
    }
    const matches = candidateIdsByComparisonKey.get(comparisonKey)
    if (matches) {
      matches.push(candidateId)
    } else {
      candidateIdsByComparisonKey.set(comparisonKey, [candidateId])
    }
  }
  const seenOwnerKeys = new Set<string>()
  return {
    owners,
    addOwner: (ownerKey) => {
      if (!ownerKey || seenOwnerKeys.has(ownerKey)) {
        return
      }
      seenOwnerKeys.add(ownerKey)
      const worktreeId = candidateIds.has(ownerKey)
        ? ownerKey
        : getPersistedWorktreeOwnerId(ownerKey)
      if (!worktreeId) {
        return
      }
      const comparisonKey = worktreeRetentionIdComparisonKey(worktreeId, platform)
      const equivalentCandidates = comparisonKey
        ? candidateIdsByComparisonKey.get(comparisonKey)
        : undefined
      if (equivalentCandidates) {
        for (const candidateId of equivalentCandidates) {
          owners.add(candidateId)
        }
      } else if (candidateIds.has(worktreeId)) {
        owners.add(worktreeId)
      }
    }
  }
}

function collectRecordKeys(
  value: unknown,
  add: (ownerKey: string | null | undefined) => void
): void {
  if (!value || typeof value !== 'object') {
    return
  }
  for (const ownerKey in value) {
    if (Object.hasOwn(value, ownerKey)) {
      add(ownerKey)
    }
  }
}

function collectWorktreeRows(
  rows: unknown,
  add: (ownerKey: string | null | undefined) => void
): void {
  if (!Array.isArray(rows)) {
    return
  }
  for (const row of rows as WorktreeRow[]) {
    add(row?.worktreeId)
  }
}

function collectBrowserRows(
  rows: unknown,
  add: (ownerKey: string | null | undefined) => void
): void {
  if (!Array.isArray(rows)) {
    return
  }
  for (const row of rows as BrowserWorktreeRow[]) {
    add(row?.worktreeId)
    add(row?.docLocation?.worktreeId)
  }
}

function collectSessionFieldOwners(
  value: unknown,
  kind: WorkspaceSessionWorktreeReferenceKind,
  add: (ownerKey: string | null | undefined) => void
): void {
  switch (kind) {
    case 'none':
      return
    case 'direct':
      add(typeof value === 'string' ? value : null)
      return
    case 'owner-keyed':
      collectRecordKeys(value, add)
      return
    case 'owner-keyed-row-arrays':
    case 'owner-keyed-browser-row-arrays':
      for (const [ownerKey, rows] of Object.entries((value ?? {}) as Record<string, unknown>)) {
        add(ownerKey)
        if (kind === 'owner-keyed-browser-row-arrays') {
          collectBrowserRows(rows, add)
        } else {
          collectWorktreeRows(rows, add)
        }
      }
      return
    case 'worktree-id-array':
      for (const ownerKey of (value ?? []) as string[]) {
        add(ownerKey)
      }
      return
    case 'row-record':
      for (const row of Object.values((value ?? {}) as Record<string, WorktreeRow>)) {
        add(row?.worktreeId)
      }
      return
    case 'row-arrays':
    case 'browser-row-arrays':
      for (const rows of Object.values((value ?? {}) as Record<string, unknown>)) {
        if (kind === 'browser-row-arrays') {
          collectBrowserRows(rows, add)
        } else {
          collectWorktreeRows(rows, add)
        }
      }
  }
}

function collectAllSessionOwnerKeys(
  session: WorkspaceSessionState,
  add: (ownerKey: string | null | undefined) => void
): void {
  for (const field of Object.keys(
    WORKSPACE_SESSION_WORKTREE_REFERENCE_KIND
  ) as (keyof WorkspaceSessionState)[]) {
    collectSessionFieldOwners(session[field], WORKSPACE_SESSION_WORKTREE_REFERENCE_KIND[field], add)
  }
}

export function addMatchingPersistedSessionWorktreeOwners(
  state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>,
  candidateIds: ReadonlySet<string>,
  platform: NodeJS.Platform = process.platform,
  owners: Set<string> = new Set<string>()
): Set<string> {
  return matchPersistedSessionWorktreeOwners(
    state,
    candidateIds,
    platform,
    owners,
    collectAllSessionOwnerKeys,
    getPersistedWorktreeOwnerId
  )
}

export function collectWorkspaceSessionWorktreeOwners(
  session: WorkspaceSessionState,
  candidateIds: ReadonlySet<string>,
  platform: NodeJS.Platform = process.platform,
  owners: Set<string> = new Set<string>()
): Set<string> {
  return matchSessionWorktreeOwners(
    session,
    candidateIds,
    platform,
    owners,
    collectAllSessionOwnerKeys,
    getPersistedWorktreeOwnerId
  )
}

export function addWorkspaceSessionWorktreeOwners(
  session: WorkspaceSessionState,
  collector: WorktreeOwnerCandidateCollector
): void {
  const { allOwnerKeys } = getOrBuildSessionWorktreeOwnersCache(session, collectAllSessionOwnerKeys)
  for (const ownerKey of allOwnerKeys) {
    collector.addOwner(ownerKey)
  }
}

export function addPersistedSessionWorktreeOwners(
  state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>,
  collector: WorktreeOwnerCandidateCollector
): void {
  addWorkspaceSessionWorktreeOwners(state.workspaceSession, collector)
  for (const session of Object.values(state.workspaceSessionsByHostId ?? {})) {
    if (session) {
      addWorkspaceSessionWorktreeOwners(session, collector)
    }
  }
}

export function collectPersistedSessionWorktreeOwners(
  state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>,
  candidateIds: ReadonlySet<string>,
  platform: NodeJS.Platform = process.platform
): Set<string> {
  return addMatchingPersistedSessionWorktreeOwners(state, candidateIds, platform)
}
