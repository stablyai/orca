import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { TERMINAL_TITLE_SCOPE } from './workspace-session-title-partitions'
import {
  getRepoSshConnectionId,
  isOwnedSshTargetId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import type { HostPersistenceState } from './workspace-session-host-persistence'
import type { WorkspaceSessionSnapshot } from './workspace-session'
import { getIndexedLastWorktreeRepoId } from './workspace-session-terminal-indexes'

/** Tab ids of a persisted `tabsByWorktree` bucket main acknowledged; non-arrays hold none. */
export function sessionTabIds(tabs: unknown): string[] {
  if (!Array.isArray(tabs)) {
    return []
  }
  const ids: string[] = []
  for (const tab of tabs) {
    if (isWorkspaceSessionRecord(tab) && typeof tab.id === 'string' && tab.id) {
      ids.push(tab.id)
    }
  }
  return ids
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

export type TerminalPresenceSnapshot = Omit<
  HostPersistenceState,
  'repos' | 'worktreesByRepo' | 'tabsByWorktree'
> &
  Pick<
    WorkspaceSessionSnapshot,
    | 'repos'
    | 'worktreesByRepo'
    | 'tabsByWorktree'
    | 'ptyIdsByTabId'
    | 'lastKnownRelayPtyIdByTabId'
    | 'pendingReconnectPtyIdByTabId'
    | 'deferredSshSessionIdsByTabId'
    | 'terminalLayoutsByTabId'
    | 'localOnlyScrollbackByTabId'
    | 'sshConnectionStates'
  >

export function restoredSessionId(
  snapshot: TerminalPresenceSnapshot,
  tabId: string
): string | undefined {
  return (
    snapshot.lastKnownRelayPtyIdByTabId[tabId] ||
    snapshot.pendingReconnectPtyIdByTabId?.[tabId] ||
    snapshot.deferredSshSessionIdsByTabId?.[tabId]
  )
}

export function hasReconnectableSession(
  snapshot: TerminalPresenceSnapshot,
  tab: { id: string; ptyId: string | null }
): boolean {
  return (
    (snapshot.ptyIdsByTabId[tab.id]?.length ?? 0) > 0 ||
    (!tab.ptyId && Boolean(restoredSessionId(snapshot, tab.id)))
  )
}

function affectsActiveConnections(
  snapshot: TerminalPresenceSnapshot,
  sessionId: string | undefined
): boolean {
  if (!sessionId) {
    return false
  }
  const connectionId = parseAppSshPtyId(sessionId)?.connectionId
  if (!connectionId || isOwnedSshTargetId(connectionId)) {
    return false
  }
  const status = snapshot.sshConnectionStates.get(connectionId)?.status
  // Connected targets are already listed unconditionally; disconnected/auth-failed are excluded.
  return Boolean(
    status && status !== 'connected' && status !== 'disconnected' && status !== 'auth-failed'
  )
}

export function applyKeyedSshRemoteSessionsForHost(args: {
  state: TerminalPresenceSnapshot
  hostId: ExecutionHostId
  wts: ReadonlySet<string>
  acknowledged: AcknowledgedWorkspaceSessionEntries
  entriesByHost: Map<ExecutionHostId, WorkspaceSessionFieldEntries>
  removalsByHost: Map<ExecutionHostId, Record<string, string[]>>
  touchedHosts: Set<ExecutionHostId>
  isContested: (field: string, worktreeId: string, entryKey?: string) => boolean
}): boolean {
  const {
    state,
    hostId,
    wts,
    acknowledged,
    entriesByHost,
    removalsByHost,
    touchedHosts,
    isContested
  } = args
  const repoById = getIndexedRepoMap(state.repos)
  const worktreeRepoIdById = getIndexedLastWorktreeRepoId(selectWorktreesByRepo(state))
  const sshNextByTab = new Map<string, string>()
  const sshCandidateTabs = new Set<string>()
  let hasSshWorktree = false
  const prevTabsField = acknowledged.acknowledgedField(hostId, TERMINAL_TITLE_SCOPE)
  for (const wt of wts) {
    const repo = repoById.get(worktreeRepoIdById.get(wt) ?? getRepoIdFromWorktreeId(wt))
    if (!repo || !getRepoSshConnectionId(repo)) {
      continue
    }
    hasSshWorktree = true
    for (const tab of state.tabsByWorktree[wt] ?? []) {
      sshCandidateTabs.add(tab.id)
      if (hasReconnectableSession(state, tab)) {
        const sessionId = tab.ptyId || restoredSessionId(state, tab.id)
        if (sessionId) {
          sshNextByTab.set(tab.id, sessionId)
        }
      }
    }
    if (isWorkspaceSessionRecord(prevTabsField)) {
      const prevTabs = prevTabsField[wt]
      for (const tabId of sessionTabIds(prevTabs)) {
        sshCandidateTabs.add(tabId)
      }
    }
  }
  if (!hasSshWorktree) {
    return true
  }

  const prevRemote = acknowledged.acknowledgedField(hostId, 'remoteSessionIdsByTabId')
  if (prevRemote === undefined) {
    return sshNextByTab.size === 0
  }
  if (!isWorkspaceSessionRecord(prevRemote)) {
    return false
  }
  const sets: [string, string][] = []
  const removes: string[] = []
  for (const tabId of sshCandidateTabs) {
    const nextSessionId = sshNextByTab.get(tabId)
    const hadPrev = Object.hasOwn(prevRemote, tabId)
    const prevValue = hadPrev ? prevRemote[tabId] : undefined
    const prevSessionId = typeof prevValue === 'string' ? prevValue : undefined
    if (nextSessionId !== undefined) {
      if (!hadPrev || prevSessionId !== nextSessionId) {
        if (
          affectsActiveConnections(state, prevSessionId) ||
          affectsActiveConnections(state, nextSessionId)
        ) {
          return false
        }
        sets.push([tabId, nextSessionId])
      }
    } else if (hadPrev) {
      if (affectsActiveConnections(state, prevSessionId)) {
        return false
      }
      removes.push(tabId)
    }
  }
  if (sets.length === 0 && removes.length === 0) {
    return true
  }
  if (removes.length > 0 && sets.length === 0) {
    const removedSet = new Set(removes)
    if (!Object.keys(prevRemote).some((key) => !removedSet.has(key))) {
      return false
    }
  }
  for (const [tabId, sessionId] of sets) {
    if (isContested('remoteSessionIdsByTabId', tabId, tabId)) {
      return false
    }
    let hostEntries = entriesByHost.get(hostId)
    if (!hostEntries) {
      hostEntries = {}
      entriesByHost.set(hostId, hostEntries)
    }
    ;(hostEntries.remoteSessionIdsByTabId ??= {})[tabId] = sessionId
    touchedHosts.add(hostId)
  }
  for (const tabId of removes) {
    if (isContested('remoteSessionIdsByTabId', tabId, tabId)) {
      return false
    }
    let hostRemovals = removalsByHost.get(hostId)
    if (!hostRemovals) {
      hostRemovals = {}
      removalsByHost.set(hostId, hostRemovals)
    }
    ;(hostRemovals.remoteSessionIdsByTabId ??= []).push(tabId)
    touchedHosts.add(hostId)
  }
  return true
}
