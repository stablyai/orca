import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  normalizeTerminalLayoutPtyOwnership,
  resolveTerminalLayoutPtyOwnershipTransfers
} from '../../../../shared/workspace-layout/terminal-topology/terminal-layout-pty-ownership'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { DurableProfileStateMutation } from '../../loading-store/store-runtime-state'
import { isWslMoveWorkspaceSessionFrozen } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { findWorktreeIdForTab } from '../../restoring-sessions/pane-identity-migration'
import { writeRestorable } from '../command-application/restorable-write'
import {
  moveRecordKey,
  rekeyPaneProfileRecords,
  writeRekeyedProfileRecords
} from '../pane-moves/terminal-leaf-move'
import type { TerminalTopologyCommitContext } from '../terminal-topology-commit'
import { keepFrozen } from '../command-application/layout-command-commit'
import { assignWorkspaceSessionPartition } from './terminal-topology-membership'

export type DuplicatePtyPaneTransfer = {
  worktreeId: string
  tabId: string
  removedLeafId: string
  retainedLeafId: string
  ptyId: string
}

function boundByOtherTab(session: WorkspaceSessionState, tabId: string, ptyId: string): boolean {
  return Object.entries(session.terminalLayoutsByTabId ?? {}).some(
    ([otherTabId, layout]) =>
      otherTabId !== tabId && Object.values(layout?.ptyIdsByLeafId ?? {}).includes(ptyId)
  )
}

export function planDuplicatePtyPaneRepair(
  session: WorkspaceSessionState,
  /** Paused WSL sessions must keep their stored trees. */
  isFrozen: (worktreeId: string) => boolean = () => false
): { session: WorkspaceSessionState; transfers: DuplicatePtyPaneTransfer[] } | null {
  let layouts: Record<string, TerminalLayoutSnapshot> | null = null
  const transfers: DuplicatePtyPaneTransfer[] = []
  for (const [tabId, layout] of Object.entries(session.terminalLayoutsByTabId ?? {})) {
    const repaired = normalizeTerminalLayoutPtyOwnership(layout)
    if (ORCA_LAYOUT_OWNER_IS_MAIN && !repaired.changed) {
      continue
    }
    // Looked up only for a tree to repair: a scan per tab made every startup quadratic in tabs.
    const worktreeId = findWorktreeIdForTab(session, tabId)
    // Frozen trees must retain ownership too.
    if (!repaired.changed || (worktreeId && isFrozen(worktreeId))) {
      continue
    }
    layouts ??= { ...session.terminalLayoutsByTabId }
    layouts[tabId] = repaired.snapshot
    for (const transfer of resolveTerminalLayoutPtyOwnershipTransfers(layout, repaired.snapshot)) {
      // Match renderer guards: valid pane keys and no terminal bound by another tab.
      if (
        worktreeId &&
        !tabId.includes(':') &&
        isTerminalLeafId(transfer.removedLeafId) &&
        isTerminalLeafId(transfer.retainedLeafId) &&
        !boundByOtherTab(session, tabId, transfer.ptyId)
      ) {
        transfers.push({ worktreeId, tabId, ...transfer })
      }
    }
  }
  return layouts ? { session: { ...session, terminalLayoutsByTabId: layouts }, transfers } : null
}

/** Sleep records and incarnations follow the dropped pane's ownership transfer. */
function rekeyPaneSessionRecords(
  session: WorkspaceSessionState,
  move: DuplicatePtyPaneTransfer
): WorkspaceSessionState {
  const from = makePaneKey(move.tabId, move.removedLeafId)
  const to = makePaneKey(move.tabId, move.retainedLeafId)
  return {
    ...session,
    // Both panes name one terminal, so the kept pane's own incarnation wins.
    terminalPtyIncarnationsByPaneKey: moveRecordKey(
      session.terminalPtyIncarnationsByPaneKey,
      from,
      to,
      undefined,
      true
    ),
    sleepingAgentSessionsByPaneKey: moveRecordKey(
      session.sleepingAgentSessionsByPaneKey,
      from,
      to,
      (record) => ({ ...record, paneKey: to })
    )
  }
}

/** Transfer owners before writing; false retains records, thrown failures skip persistence for retry. */
export function repairDuplicatePtyPanesMutation(
  context: TerminalTopologyCommitContext,
  transfer: (move: DuplicatePtyPaneTransfer) => boolean
): () => DurableProfileStateMutation<number> {
  return () => {
    const plans = context
      .hostIds()
      // Paired-server partitions are display copies of server-owned layouts.
      .filter((hostId) => !hostId.startsWith('runtime:'))
      .flatMap((hostId: WorkspaceSessionPartitionId) => {
        const plan = planDuplicatePtyPaneRepair(
          context.getSession(hostId),
          (worktreeId) =>
            hostId === LOCAL_EXECUTION_HOST_ID && isWslMoveWorkspaceSessionFrozen(worktreeId)
        )
        return plan ? [{ hostId, ...plan }] : []
      })
    if (plans.length === 0) {
      return { value: 0, persist: false }
    }
    let moved: Set<DuplicatePtyPaneTransfer>
    try {
      moved = new Set(plans.flatMap((plan) => plan.transfers.filter(transfer)))
    } catch (error) {
      console.warn('[persistence] duplicate-terminal pane repair skipped:', error)
      return { value: 0, persist: false }
    }
    const restores = plans.map(({ hostId, session, transfers }) =>
      writeRestorable(
        () => context.getSession(hostId),
        (value) => context.markDirty(assignWorkspaceSessionPartition(context.state, hostId, value)),
        keepFrozen(
          hostId,
          transfers.filter((move) => moved.has(move)).reduce(rekeyPaneSessionRecords, session),
          context
        )
      )
    )
    for (const move of moved) {
      restores.push(
        ...writeRekeyedProfileRecords(
          rekeyPaneProfileRecords(
            context.state,
            { tabId: move.tabId, leafId: move.removedLeafId },
            { tabId: move.tabId, leafId: move.retainedLeafId }
          ),
          context
        )
      )
    }
    return {
      value: plans.length,
      // Undo newest-first, preserving any later replacement writes.
      rollback: () => {
        for (let index = restores.length - 1; index >= 0; index -= 1) {
          restores[index]?.()
        }
      }
    }
  }
}
