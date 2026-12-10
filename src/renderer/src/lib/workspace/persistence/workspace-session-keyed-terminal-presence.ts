import { TERMINAL_TITLE_SCOPE } from './workspace-session-title-partitions'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isTeammateViewHostId } from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { isSecondaryAppWindow } from '../ownership/window-ownership-client'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import type { HostPersistenceState, HostSessionRouting } from './workspace-session-host-persistence'
import type { KeyedTerminalPresenceScope } from './workspace-session-keyed-write'
import { worktreeIdForTerminalLayoutTab } from './main-owned-terminal-layout-keyed'
import { isSkippedMainOwnedPartition } from './secondary-window-session-patch'
import { hasAnySshRepo } from './workspace-session-terminal-indexes'
import {
  activeWorktreesByHost,
  hasLingeringRemovedTabBuffers,
  orderActiveWorktrees
} from './workspace-session-keyed-active-worktrees'
import {
  applyKeyedSshRemoteSessionsForHost,
  hasReconnectableSession,
  isStringArray,
  type TerminalPresenceSnapshot
} from './workspace-session-keyed-ssh-presence'

function isTerminalPresenceSnapshot(
  state: HostPersistenceState
): state is TerminalPresenceSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only reads optional fields, each checked below before narrowing.
  const candidate = state as Partial<TerminalPresenceSnapshot>
  return (
    candidate.tabsByWorktree !== undefined &&
    candidate.ptyIdsByTabId !== undefined &&
    candidate.lastKnownRelayPtyIdByTabId !== undefined &&
    candidate.terminalLayoutsByTabId !== undefined &&
    candidate.sshConnectionStates !== undefined
  )
}

export function isEmptyContainerHost(
  state: HostPersistenceState,
  hostId: ExecutionHostId
): boolean {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  if (
    !(state.hydratedRuntimeSessionHostIds ?? []).includes(hostId) ||
    state.contestedHostWorkspaceSessions?.[hostId]
  ) {
    return false
  }
  return state.repos.some((repo) => getRepoExecutionHostId(repo) === hostId)
}

export type ApplyKeyedTerminalPresenceArgs = {
  state: HostPersistenceState
  routing: HostSessionRouting
  hostIdByWorktreeId: (worktreeId: string) => ExecutionHostId
  acknowledged: AcknowledgedWorkspaceSessionEntries
  terminalPresence: KeyedTerminalPresenceScope
  entriesByHost: Map<ExecutionHostId, WorkspaceSessionFieldEntries>
  removalsByHost: Map<ExecutionHostId, Record<string, string[]>>
  fieldsByHost: Map<ExecutionHostId, WorkspaceSessionPatch>
  touchedHosts: Set<ExecutionHostId>
  recordHostInput: (hostId: ExecutionHostId, input: string) => void
  presenceInputs: readonly string[]
  isContested: (field: string, worktreeId: string, entryKey?: string) => boolean
}

/**
 * Incrementally compute `activeWorktreeIdsOnShutdown` and `remoteSessionIdsByTabId` for the
 * worktrees touched by `tabsByWorktree`, `ptyIdsByTabId`, or `lastKnownRelayPtyIdByTabId`.
 * Returns `false` when a rare structural transition requires the whole-host fallback.
 */
export function applyKeyedTerminalPresence(args: ApplyKeyedTerminalPresenceArgs): boolean {
  const {
    state,
    hostIdByWorktreeId,
    acknowledged,
    terminalPresence,
    entriesByHost,
    removalsByHost,
    fieldsByHost,
    touchedHosts,
    recordHostInput,
    presenceInputs,
    isContested
  } = args

  if (!isTerminalPresenceSnapshot(state)) {
    return false
  }

  const secondary = isSecondaryAppWindow()
  if (
    !secondary &&
    !acknowledged.hasAcknowledgedField(LOCAL_EXECUTION_HOST_ID, 'activeConnectionIdsAtShutdown')
  ) {
    return false
  }

  const worktreesByHost = new Map<ExecutionHostId, Set<string>>()
  const addWorktree = (wt: string): boolean => {
    const hostId = hostIdByWorktreeId(wt)
    if (isSkippedMainOwnedPartition(hostId)) {
      return true
    }
    if (
      isTeammateViewHostId(hostId) ||
      isContested('activeWorktreeIdsOnShutdown', wt) ||
      isContested(TERMINAL_TITLE_SCOPE, wt)
    ) {
      return false
    }
    let set = worktreesByHost.get(hostId)
    if (!set) {
      set = new Set()
      worktreesByHost.set(hostId, set)
    }
    set.add(wt)
    return true
  }

  if (terminalPresence.tabsWorktrees) {
    for (const wt of terminalPresence.tabsWorktrees) {
      if (!addWorktree(wt)) {
        return false
      }
    }
  }
  if (terminalPresence.tabIds) {
    for (const tabId of terminalPresence.tabIds) {
      const wt = worktreeIdForTerminalLayoutTab(state, tabId)
      if (wt === null) {
        return false
      }
      if (wt === undefined) {
        if (
          !terminalPresence.tabsWorktrees &&
          acknowledged.hostsHoldingKey('remoteSessionIdsByTabId', tabId).length > 0
        ) {
          return false
        }
        continue
      }
      if (!addWorktree(wt)) {
        return false
      }
    }
  }

  if (
    terminalPresence.tabsWorktrees &&
    hasLingeringRemovedTabBuffers(
      state,
      acknowledged,
      worktreesByHost,
      terminalPresence.tabsWorktrees
    )
  ) {
    return false
  }

  const checkSsh = !secondary && hasAnySshRepo(state.repos)

  // Main rewrites activeWorktreeIdsOnShutdown on saves and the window forgets it; a whole write would
  // resend each such host's full list, so carry the same, computed in one scan.
  let fullActive: Map<ExecutionHostId, string[]> | null | undefined
  const resendForgottenActive = (hostId: ExecutionHostId): boolean => {
    fullActive ??= activeWorktreesByHost(state, hostIdByWorktreeId, isContested)
    if (!fullActive) {
      return false
    }
    const list = fullActive.get(hostId) ?? []
    if (list.length > 0 || isEmptyContainerHost(state, hostId)) {
      let hostFields = fieldsByHost.get(hostId)
      if (!hostFields) {
        hostFields = {}
        fieldsByHost.set(hostId, hostFields)
      }
      hostFields.activeWorktreeIdsOnShutdown = list
      touchedHosts.add(hostId)
      for (const input of presenceInputs) {
        recordHostInput(hostId, input)
      }
    }
    return true
  }

  for (const [hostId, wts] of worktreesByHost) {
    for (const input of presenceInputs) {
      recordHostInput(hostId, input)
    }
    const prevActive = acknowledged.acknowledgedField(hostId, 'activeWorktreeIdsOnShutdown')
    const containerHost = isEmptyContainerHost(state, hostId)
    if (prevActive === undefined) {
      if (!resendForgottenActive(hostId)) {
        return false
      }
    } else if (isStringArray(prevActive)) {
      const prevSet = new Set(prevActive)
      const added: string[] = []
      const removed = new Set<string>()
      for (const wt of wts) {
        const isActive = (state.tabsByWorktree[wt] ?? []).some((tab) =>
          hasReconnectableSession(state, tab)
        )
        const wasActive = prevSet.has(wt)
        if (isActive && !wasActive) {
          added.push(wt)
        } else if (!isActive && wasActive) {
          removed.add(wt)
        }
      }
      if (added.length > 0 || removed.size > 0) {
        let nextActive: string[]
        if (added.length === 0) {
          nextActive = prevActive.filter((id) => !removed.has(id))
        } else if (prevActive.length === 0 && added.length === 1) {
          nextActive = [added[0]!]
        } else {
          const nextSet = new Set(prevActive)
          for (const id of removed) {
            nextSet.delete(id)
          }
          for (const id of added) {
            nextSet.add(id)
          }
          nextActive = orderActiveWorktrees(state.tabsByWorktree, nextSet)
        }
        if (nextActive.length === 0 && !containerHost) {
          return false
        }
        let hostFields = fieldsByHost.get(hostId)
        if (!hostFields) {
          hostFields = {}
          fieldsByHost.set(hostId, hostFields)
        }
        hostFields.activeWorktreeIdsOnShutdown = nextActive
        touchedHosts.add(hostId)
      }
    } else {
      return false
    }

    if (
      checkSsh &&
      !applyKeyedSshRemoteSessionsForHost({
        state,
        hostId,
        wts,
        acknowledged,
        entriesByHost,
        removalsByHost,
        touchedHosts,
        isContested
      })
    ) {
      return false
    }
  }

  const untouchedCandidates = new Set<ExecutionHostId>([
    LOCAL_EXECUTION_HOST_ID,
    ...(state.hydratedRuntimeSessionHostIds ?? [])
  ])
  if (fullActive) {
    fullActive.forEach((_, hostId) => untouchedCandidates.add(hostId))
  }
  for (const hostId of untouchedCandidates) {
    if (
      worktreesByHost.has(hostId) ||
      isSkippedMainOwnedPartition(hostId) ||
      isTeammateViewHostId(hostId) ||
      acknowledged.acknowledgedField(hostId, 'activeWorktreeIdsOnShutdown') !== undefined
    ) {
      continue
    }
    if (!resendForgottenActive(hostId)) {
      return false
    }
  }

  return true
}
