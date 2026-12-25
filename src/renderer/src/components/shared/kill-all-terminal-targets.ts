import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import {
  collectPtyIdsForTab,
  type TerminalTabRetirementState
} from '@/store/terminals/retirement/terminal-tab-retirement'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'

export type KillAllTerminalSurfaceState = TerminalTabRetirementState &
  Pick<AppState, 'activeWorktreeId'>

type TabEvidence = { rowPtyId?: string | null; unifiedHost?: string | null }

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
  const owned = new Map<string, Set<string>>()
  for (const [worktreeId, byTerminal] of evidenceByWorktree) {
    if (resolveTerminalPtyOwner(state, worktreeId).kind !== 'non-runtime') {
      continue
    }
    // A server's split pane or a pending tab's host stamp keeps the whole tab open, even in our workspace.
    const ids = new Set<string>()
    for (const [terminalId, { rowPtyId, unifiedHost }] of byTerminal) {
      if (
        parseExecutionHostId(unifiedHost)?.kind !== 'runtime' &&
        !collectPtyIdsForTab(state, terminalId, rowPtyId).some(isRemoteRuntimePtyId)
      ) {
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
