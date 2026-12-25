import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from './own-workspace-entries'
import { resolveTerminalPtyOwner } from './terminal-worktree-route'
import { resolveWorktreeOperationRouteResultForHost } from './worktree-operation-route'
import type { TerminalTabRetirementState } from '@/store/terminals/retirement/terminal-tab-retirement'
import {
  terminalPtyHostEvidence,
  type HostEvidence
} from '@/store/repos/repo-removal-host-twin-attribution'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export type KillAllTerminalSurfaceState = TerminalTabRetirementState &
  Pick<AppState, 'activeWorktreeId'>

type TabEvidence = { rowPtyId?: string | null; unifiedHost?: string | null }

/** The tab's own PTYs and host stamp decide; the workspace's owner speaks only for a tab they don't settle. */
function isOwnTerminal(
  state: KillAllTerminalSurfaceState,
  worktreeId: string,
  evidence: readonly HostEvidence[],
  isOwnWorkspace: boolean
): boolean {
  let isProven = false
  let isUnclear = false
  for (const host of evidence) {
    if (host === null) {
      continue
    }
    // Off this computer, with no owner named.
    if (host === 'foreign') {
      return false
    }
    // An `ssh:` host may be reached through a paired server.
    const route = resolveWorktreeOperationRouteResultForHost(
      state,
      worktreeId,
      host === 'non-runtime' ? LOCAL_EXECUTION_HOST_ID : host
    )
    if (route.kind !== 'resolved') {
      isUnclear = true
    } else if (route.route.runtimeEnvironmentId !== null) {
      return false
    } else {
      isProven = true
    }
  }
  return (isProven && !isUnclear) || isOwnWorkspace
}

// A paired server's tab is that server's to close (#38135), and an unproven owner stays open.
// Indexed once per pass, so a bulk close stays linear in the number of tabs.
function ownedTerminalIdsByWorktree(state: KillAllTerminalSurfaceState): Map<string, Set<string>> {
  const evidenceByWorktree = new Map<string, Map<string, TabEvidence>>()
  const evidenceFor = (worktreeId: string, terminalId: string): TabEvidence => {
    const byTerminal = evidenceByWorktree.get(worktreeId) ?? new Map<string, TabEvidence>()
    evidenceByWorktree.set(worktreeId, byTerminal)
    const evidence = byTerminal.get(terminalId) ?? {}
    byTerminal.set(terminalId, evidence)
    return evidence
  }
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      evidenceFor(worktreeId, tab.id).rowPtyId ??= tab.ptyId
    }
  }
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.contentType === 'terminal') {
        evidenceFor(worktreeId, tab.entityId).unifiedHost ??= tab.executionHostId
      }
    }
  }
  // Selecting one host's copy of a contested workspace doesn't say whose its tabs are.
  const unselected = { ...state, activeWorkspaceExecutionHostId: null }
  const owned = new Map<string, Set<string>>()
  for (const [worktreeId, byTerminal] of evidenceByWorktree) {
    // A selection the rows contradict names a host whose row isn't loaded, so both must say it's ours.
    const isOwnWorkspace = [unselected, state].every(
      (view) => resolveTerminalPtyOwner(view, worktreeId).kind === 'non-runtime'
    )
    const ids = new Set<string>()
    for (const [terminalId, { rowPtyId, unifiedHost }] of byTerminal) {
      const evidence = [
        ...terminalPtyHostEvidence(state, terminalId, rowPtyId),
        parseExecutionHostId(unifiedHost)?.id ?? null
      ]
      if (isOwnTerminal(state, worktreeId, evidence, isOwnWorkspace)) {
        ids.add(terminalId)
      }
    }
    owned.set(worktreeId, ids)
  }
  return owned
}

export function snapshotKillAllTerminalSurfaceIds(
  state: KillAllTerminalSurfaceState = useAppStore.getState()
): string[] {
  const targetIds = new Set<string>()
  for (const ids of ownedTerminalIdsByWorktree(state).values()) {
    ids.forEach((id) => targetIds.add(id))
  }
  return [...targetIds]
}

export function getKillAllTargetIndex(
  state: KillAllTerminalSurfaceState,
  targetIds: ReadonlySet<string>
): {
  ownerByTargetId: Map<string, string>
  terminalIdsByWorktree: Map<string, Set<string>>
} {
  const ownerByTargetId = new Map<string, string>()
  const terminalIdsByWorktree = new Map<string, Set<string>>()
  const owned = ownedTerminalIdsByWorktree(state)
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    const ids = terminalIdsByWorktree.get(worktreeId) ?? new Set<string>()
    for (const tab of tabs) {
      ids.add(tab.id)
      if (
        targetIds.has(tab.id) &&
        !ownerByTargetId.has(tab.id) &&
        owned.get(worktreeId)?.has(tab.id)
      ) {
        ownerByTargetId.set(tab.id, worktreeId)
      }
    }
    terminalIdsByWorktree.set(worktreeId, ids)
  }
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    const ids = terminalIdsByWorktree.get(worktreeId) ?? new Set<string>()
    for (const tab of tabs) {
      if (tab.contentType === 'terminal') {
        ids.add(tab.entityId)
      }
      if (
        tab.contentType === 'terminal' &&
        targetIds.has(tab.entityId) &&
        !ownerByTargetId.has(tab.entityId) &&
        owned.get(worktreeId)?.has(tab.entityId)
      ) {
        ownerByTargetId.set(tab.entityId, worktreeId)
      }
    }
    terminalIdsByWorktree.set(worktreeId, ids)
  }
  return { ownerByTargetId, terminalIdsByWorktree }
}
