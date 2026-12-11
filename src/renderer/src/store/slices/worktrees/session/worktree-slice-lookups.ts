import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { captureWorkspaceTerminalNoticeRemoval } from '../../../terminals/retirement/terminal-notice-removal'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { getTerminalActivationSpawnSuppression } from '../../../terminals/pty/terminal-activation-spawn-suppression'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { gridCellHost, pruneGridView } from '@/lib/workspace/grid-view/grid-view-core-store'
import { buildWorktreePurgeState } from '../teardown/worktree-purge-state'
import { locateTerminalTab } from '../../../terminals/ownership/terminal-tab-location'
import {
  admitTerminalRecoveryRemount,
  nextTerminalRecoveryLedger,
  settledTerminalRecoveryLedger
} from '../../../terminals/pty/terminal-tab-recovery-ledger'
import type {
  TerminalRecoveryRemountRequest,
  TerminalRecoveryRemountResult
} from '../../../terminals/pty/terminal-tab-recovery-ledger'
import { settleAttentionRemovedBy } from '../../workspace-attention/attention-removal-follow-up'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { flushPurgedWorkspaceEdits } from '../teardown/removed-workspace-unsaved-files'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'

export function createSetRenamingWorktreeId(
  set: WorktreeSliceSet,
  _get: WorktreeSliceGet
): WorktreeSlice['setRenamingWorktreeId'] {
  return (request) => {
    set({
      renamingWorktreeId: typeof request === 'string' ? { worktreeId: request } : request
    })
  }
}

export function createRemountTerminalTabForRecovery(
  set: WorktreeSliceSet,
  _get: WorktreeSliceGet
): WorktreeSlice['remountTerminalTabForRecovery'] {
  return (tabId, request) => {
    const remountRequest: TerminalRecoveryRemountRequest = request ?? {
      // The lifetime bridge's host-hydration remount is an external trigger: it
      // is not a heal attempt, so it neither consumes nor consults the ledger.
      reason: 'reattach-unverifiable',
      trigger: 'external',
      now: Date.now()
    }
    let result: TerminalRecoveryRemountResult = {
      remounted: false,
      declinedBy: 'tab-missing'
    }
    set((s) => {
      const location = locateTerminalTab(s.tabsByWorktree, tabId)
      // Re-admit inside write after async liveness probe; another detector may have spent the row’s budget meanwhile.
      const admission = admitTerminalRecoveryRemount(location?.tab, remountRequest)
      if (!location || !admission.admitted) {
        if (admission.admitted) {
          result = { remounted: false, declinedBy: 'tab-missing' }
        } else {
          const { admitted: _admitted, ...decline } = admission
          result = { remounted: false, ...decline }
        }
        return s
      }
      const { worktreeId, index, tab } = location
      const nextTabs = s.tabsByWorktree[worktreeId].slice()
      const pendingStartup = s.pendingStartupByTabId[tabId]
      // Why: bump generation to remount a pane whose renderer died while its PTY stayed alive, so it reattaches, not spawns.
      const nextTabGeneration = (tab.generation ?? 0) + 1
      // External remount skips ledger admission/write; generation alone supersedes the old attempt as a new trigger.
      const recovery =
        remountRequest.trigger === 'external'
          ? tab.recovery
          : nextTerminalRecoveryLedger(tab, remountRequest, nextTabGeneration)
      nextTabs[index] = {
        ...tab,
        generation: nextTabGeneration,
        // Why: recovery isn't a user interaction — suppress its PTY updates from reshuffling Recent, like activation remounts.
        pendingActivationSpawn: getTerminalActivationSpawnSuppression(
          s.terminalLayoutsByTabId[tab.id]
        ),
        // The remount and the budget it spends are one write, so no disposal,
        // release path or index drift can undo half of it (crash b5cfc6ca).
        ...(recovery ? { recovery } : {})
      }
      result = { remounted: true, generation: recovery?.generation ?? 0 }
      return {
        tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[worktreeId, nextTabs]]),
        ...(pendingStartup
          ? {
              // Remount needs a distinct startup record so stale-pane teardown cannot consume the successor’s command.
              pendingStartupByTabId: replaceRecordEntries(s.pendingStartupByTabId, [
                [tabId, { ...pendingStartup }]
              ])
            }
          : {})
      }
    })
    return result
  }
}

export function createSettleTerminalTabRecovery(
  set: WorktreeSliceSet,
  _get: WorktreeSliceGet
): WorktreeSlice['settleTerminalTabRecovery'] {
  return (tabId, generation, outcome) => {
    set((s) => {
      const location = locateTerminalTab(s.tabsByWorktree, tabId)
      if (!location) {
        return s
      }
      const { worktreeId, index, tab } = location
      const recovery = settledTerminalRecoveryLedger(tab, generation, outcome)
      if (!recovery) {
        return s
      }
      const nextTabs = s.tabsByWorktree[worktreeId].slice()
      nextTabs[index] = { ...tab, recovery }
      return { tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[worktreeId, nextTabs]]) }
    })
  }
}

export function createAllWorktrees(
  _set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['allWorktrees'] {
  return () => Object.values(selectWorktreesByRepo(get())).flat()
}

export function createGetKnownWorktreeById(
  _set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['getKnownWorktreeById'] {
  return (worktreeId, executionHostId) => findKnownWorktreeById(get(), worktreeId, executionHostId)
}

/** The host a grid cell runs on: the one it was added from, else its project's. */
export function gridCellExecutionHost(
  state: Pick<ReturnType<WorktreeSliceGet>, 'repos'>,
  workspaceId: string
): ExecutionHostId {
  const recorded = gridCellHost(workspaceId)
  if (recorded) {
    return recorded
  }
  const repo = state.repos.find(
    (candidate) => candidate.id === getRepoIdFromWorktreeId(workspaceId)
  )
  return repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID
}

export function createPurgeWorktreeTerminalState(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['purgeWorktreeTerminalState'] {
  return (worktreeTargets) => {
    const purgeableWorktreeTargets = worktreeTargets.filter((target) => {
      const worktreeId = typeof target === 'string' ? target : target.id
      return worktreeId !== FLOATING_TERMINAL_WORKTREE_ID
    })
    if (purgeableWorktreeTargets.length === 0) {
      return
    }
    // A host-targeted purge drops only a cell opened on that host (or on the default one).
    pruneGridView(
      (workspaceId) =>
        !purgeableWorktreeTargets.some((target) =>
          typeof target === 'string'
            ? target === workspaceId
            : target.id === workspaceId &&
              (!target.hostId || gridCellExecutionHost(get(), workspaceId) === target.hostId)
        )
    )
    const retireNotices = captureWorkspaceTerminalNoticeRemoval(
      get(),
      purgeableWorktreeTargets.map((target) => (typeof target === 'string' ? target : target.id))
    )
    // Why before the purge: delayed views must commit text the purge may offer back.
    flushPurgedWorkspaceEdits(
      get(),
      purgeableWorktreeTargets.map((target) =>
        typeof target === 'string' ? { id: target } : target
      )
    )
    settleAttentionRemovedBy(set, get, () =>
      get().updateAgentStatusState((s, changedPaneKeys) =>
        buildWorktreePurgeState(s, purgeableWorktreeTargets, changedPaneKeys)
      )
    )
    retireNotices(get())
  }
}
