// Lazy-loaded bundle of switch-on (ORCA_LAYOUT_OWNER=main) main-process modules.
// Keep Electron-free so orcad and plain-Node runtimes share the same entry.
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-resume'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { parseWindowViewRecord } from '../../shared/workspace-layout/persistence/window-view-record'
import {
  forgetHeldLayouts,
  forgetHeldWorktrees,
  refileHeldLayouts
} from '../persistence/loading-store/workspace-sessions/held-layouts'
import {
  dropInvalidWorkspaceLayoutsAtLoad,
  dropWorkspacesTheListingInvalidates
} from '../persistence/restoring-sessions/invalid-workspace-layout-purge'
import {
  bindPersistedTabTerminalPanes,
  sweepPersistedUnattachedTerminalRows
} from '../persistence/restoring-sessions/tab-terminal-pane-binding-repair'
import * as layoutCommandPersistenceOps from '../persistence/terminal-topology/layout-command-persistence-ops'
import { applyCommandToSession } from '../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { windowViewPatchForMain, windowViewSaveForMain } from '../persistence/window-save-view'
import { windowWrittenWorkspaces } from '../persistence/window-session-written-workspaces'
import {
  rekeyMovedPaneOwners,
  repairDuplicatePtyPanesOnStart
} from '../runtime/terminal/identity/moved-pane-owner-rekey'
import { applyWindowLayoutCommand } from '../runtime/terminal/layout/runtime-layout-apply'
import { mainTerminalSurfaces } from '../runtime/terminal/surface/main-terminal-surfaces'
import { mainTerminalSourceInputs } from '../runtime/terminal/surface/pty-pane-query'
import { runtimeLayoutLoadContext } from '../runtime/terminal/surface/workspace-layout-projection'
import { WorkspaceLayoutStream } from '../runtime/terminal/surface/workspace-layout-stream'

/** Apply only captured resume-record changes to existing panes so later wakes remain intact. */
function withQuitSleepRecords(
  hostId: string | undefined,
  session: WorkspaceSessionState,
  records: readonly SleepingAgentSessionRecord[]
): WorkspaceSessionState {
  const byWorkspace = Map.groupBy(records, (record) => record.worktreeId)
  let current = session
  for (const [workspace, workspaceRecords] of byWorkspace) {
    const change = applyCommandToSession(
      normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID,
      current,
      {
        type: 'sleep',
        workspace,
        paneKeys: workspaceRecords.map((record) => record.paneKey),
        records: workspaceRecords,
        recordOnly: true
      }
    )
    current = change.session ?? current
  }
  return current
}

function repairPersistedWorkspaceLayoutsAtLoad(
  store: Parameters<typeof dropInvalidWorkspaceLayoutsAtLoad>[0],
  state: PersistedState
): PersistedState {
  dropInvalidWorkspaceLayoutsAtLoad(store, state)
  return bindPersistedTabTerminalPanes(sweepPersistedUnattachedTerminalRows(state))
}

function createWorkspaceLayoutStream(
  deps: ConstructorParameters<typeof WorkspaceLayoutStream>[0]
): WorkspaceLayoutStream {
  return new WorkspaceLayoutStream(deps)
}

export const MAIN_LAYOUT_OWNER_BUNDLE = {
  mainTerminalSurfaces,
  createWorkspaceLayoutStream,
  runtimeLayoutLoadContext,
  mainTerminalSourceInputs,
  applyWindowLayoutCommand,
  rekeyMovedPaneOwners,
  repairDuplicatePtyPanesOnStart,
  windowViewSaveForMain,
  windowViewPatchForMain,
  parseWindowViewRecord,
  windowWrittenWorkspaces,
  withQuitSleepRecords,
  forgetHeldLayouts,
  forgetHeldWorktrees,
  refileHeldLayouts,
  repairPersistedWorkspaceLayoutsAtLoad,
  dropWorkspacesTheListingInvalidates,
  layoutCommandPersistenceOps
} as const

export type MainLayoutOwnerBundle = typeof MAIN_LAYOUT_OWNER_BUNDLE
