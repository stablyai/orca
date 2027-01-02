import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { WindowViewRecord } from '#shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { Store } from '../persistence/loading-store/store'
import type { WrittenWorkspaceScope } from '../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { applyCommandToSession } from '../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import {
  windowViewSaveForMainWithTouched,
  type ReconnectFactsFor
} from '../persistence/window-save-view'
import { windowWrittenWorkspacesForFullSave } from '../persistence/window-session-written-workspaces'

export type QuitResumeRecordsFor = (session: WorkspaceSessionState) => SleepingAgentSessionRecord[]

/** Apply only captured resume-record changes to existing panes so later wakes remain intact. */
function withQuitSleepRecords(
  hostId: string | undefined,
  session: WorkspaceSessionState,
  records: readonly SleepingAgentSessionRecord[]
): { session: WorkspaceSessionState; workspaces: Set<string> | undefined } {
  const byWorkspace = Map.groupBy(records, (record) => record.worktreeId)
  let current = session
  let workspaces: Set<string> | undefined = new Set<string>()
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
    if (change.session) {
      current = change.session
      if (!change.workspaces) {
        workspaces = undefined
      } else if (workspaces) {
        for (const ws of change.workspaces) {
          workspaces.add(ws)
        }
      }
    }
  }
  return { session: current, workspaces }
}

function isUnchangedFullSession(
  stored: WorkspaceSessionState,
  next: WorkspaceSessionState
): boolean {
  const storedFields: Readonly<Record<string, unknown>> = stored
  const nextFields: Readonly<Record<string, unknown>> = next
  for (const key of new Set([...Object.keys(storedFields), ...Object.keys(nextFields)])) {
    const prevValue = storedFields[key]
    const nextValue = nextFields[key]
    if (prevValue === nextValue) {
      continue
    }
    if (
      prevValue === undefined ||
      nextValue === undefined ||
      !structuralValuesEqual(prevValue, nextValue)
    ) {
      return false
    }
  }
  return true
}

/** Keep main's layout, write the window's view record (scrollback included) and apply main's quit capture. */
export function stagedSessionForMain(
  store: Pick<Store, 'getWorkspaceSession'>,
  state: WorkspaceSessionState,
  hostId: ExecutionHostId | undefined,
  view: WindowViewRecord | undefined,
  quitResumeRecordsFor: QuitResumeRecordsFor,
  reconnectFactsFor: ReconnectFactsFor | undefined
): { session: WorkspaceSessionState; written?: WrittenWorkspaceScope; unchanged: boolean } {
  const session = store.getWorkspaceSession(hostId)
  const quitRecords = quitResumeRecordsFor(session)
  const quitApplied =
    quitRecords.length > 0
      ? withQuitSleepRecords(hostId, session, quitRecords)
      : { session, workspaces: new Set<string>() }
  const { session: nextSession, touched } = windowViewSaveForMainWithTouched({
    stored: quitApplied.session,
    save: state,
    hostId,
    record: view,
    reconnectFacts: reconnectFactsFor,
    cacheOwner: store
  })
  const unchanged =
    quitRecords.length === 0 &&
    touched !== null &&
    touched.size === 0 &&
    isUnchangedFullSession(session, nextSession)
  if (unchanged) {
    return { session, written: { workspaces: new Set() }, unchanged: true }
  }
  const saveWritten = touched
    ? windowWrittenWorkspacesForFullSave(quitApplied.session, nextSession, touched)
    : undefined
  if (!saveWritten || !quitApplied.workspaces) {
    return { session: nextSession, unchanged: false }
  }
  if (quitApplied.workspaces.size === 0) {
    return { session: nextSession, written: saveWritten, unchanged: false }
  }
  const workspaces = new Set(saveWritten.workspaces)
  for (const ws of quitApplied.workspaces) {
    workspaces.add(ws)
  }
  return { session: nextSession, written: { ...saveWritten, workspaces }, unchanged: false }
}
