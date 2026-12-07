import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { isTeammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { isTeammateHomesSessionPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  parseWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export type MovedInRuntimeWorkspace = {
  readonly identity: string
  readonly workspaceKey: string
}

const SESSION_RECORD_FIELDS = [
  'tabsByWorktree',
  'terminalLayoutsByTabId',
  'openFilesByWorktree',
  'markdownFrontmatterVisible',
  'browserTabsByWorktree',
  'browserPagesByWorkspace',
  'clientHostedBrowserPagesByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeFileIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId',
  'sleepingAgentSessionsByPaneKey',
  'closedTerminalTabTombstonesByTabId',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment',
  'tabListChangedAtByWorktree'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

function hasNonEmptyRecord(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  )
}

/**
 * True when a session read carries no persisted state (e.g. `getDefaultWorkspaceSession()` for
 * an unpersisted/refused/unavailable host partition). Move-in must not wipe live tabs with it.
 */
export function isEmptyDefaultWorkspaceSession(
  session: WorkspaceSessionState | null | undefined
): boolean {
  if (!session) {
    return true
  }
  if (
    session.activeRepoId != null ||
    session.activeWorktreeId != null ||
    session.activeTabId != null ||
    session.activeWorkspaceKey != null ||
    session.activeWorkspaceExecutionHostId != null
  ) {
    return false
  }
  if (
    (session.browserUrlHistory?.length ?? 0) > 0 ||
    (session.workspaceDocHistory?.length ?? 0) > 0 ||
    (session.activeWorktreeIdsOnShutdown?.length ?? 0) > 0
  ) {
    return false
  }
  for (const field of SESSION_RECORD_FIELDS) {
    if (hasNonEmptyRecord(session[field])) {
      return false
    }
  }
  return true
}

/**
 * Find writable runtime-partition workspaces whose ownership just transitioned into `thisWindowKey`
 * (move back, close of another window, gather, or transfer into an existing window).
 * Teammate-view hosts are excluded because main refuses window writes for them and returns defaults.
 */
export function collectMovedInRuntimeWorkspaces(
  prev: WindowOwnershipSnapshot,
  next: WindowOwnershipSnapshot,
  thisWindowKey: string
): Map<ExecutionHostId, MovedInRuntimeWorkspace[]> {
  const byHost = new Map<ExecutionHostId, Map<string, string>>()
  const candidates = new Set<string>([
    ...Object.keys(prev.ownerByWorkspace),
    ...Object.keys(next.ownerByWorkspace)
  ])
  for (const identity of candidates) {
    const prevOwner = prev.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
    const nextOwner = next.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
    if (prevOwner === thisWindowKey || nextOwner !== thisWindowKey) {
      continue
    }
    const parsed = parseWorktreeHostIdentity(identity)
    if (!parsed) {
      continue
    }
    const hostId = getExecutionHostIdFromWorktreeHostIdentity(parsed)
    if (
      !hostId ||
      isTeammateViewHostId(hostId) ||
      isTeammateHomesSessionPartition(hostId) ||
      parseExecutionHostId(hostId)?.kind !== 'runtime'
    ) {
      continue
    }
    const workspaceKey = normalizeWorkspaceSessionKeyToWorkspaceId(
      getWorktreeIdFromHostIdentity(parsed)
    )
    let entries = byHost.get(hostId)
    if (!entries) {
      entries = new Map()
      byHost.set(hostId, entries)
    }
    entries.set(identity, workspaceKey)
  }
  const result = new Map<ExecutionHostId, MovedInRuntimeWorkspace[]>()
  for (const [hostId, entries] of byHost) {
    result.set(
      hostId,
      [...entries.entries()].map(([identity, workspaceKey]) => ({ identity, workspaceKey }))
    )
  }
  return result
}
