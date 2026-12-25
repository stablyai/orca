import { acpLaunchSpecFor } from '../../../../acp/launch/acp-launch-registry'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import {
  backgroundStopRequestedSince,
  onBackgroundStopRequested
} from '../../../../native-chat/agent-session-wire/termination/background-stop-requests'

type StatusRows = {
  getStatusSnapshotForPane: (paneKey: string) => readonly AgentStatusIpcPayload[]
}
type ChildWorkRows = {
  structuredChildWork: Pick<typeof agentHookServer.structuredChildWork, 'recordsForPane'>
}

/** A chat whose turn its own background tasks (or a pending self-wake fallback) hold open. */
export function chatWaitsOnBackground(
  rows: StatusRows,
  sessionId: string,
  hasPendingFallback?: (paneKey: string) => boolean
): boolean {
  const paneKey = chatPaneKey(sessionId)
  return (
    hasPendingFallback?.(paneKey) === true ||
    rows.getStatusSnapshotForPane(paneKey).some((row) => agentBackgroundWait(row) !== null)
  )
}

/** For other agents a background command (a dev server) outlives its turn and explains no silence. */
function chatRunsInTurnBackgroundCommand(rows: ChildWorkRows, sessionId: string): boolean {
  return rows.structuredChildWork
    .recordsForPane(chatPaneKey(sessionId))
    .some(
      (child) =>
        child.kind === 'command' &&
        child.membership === 'live' &&
        child.state === 'working' &&
        child.residency === 'background' &&
        child.parentChildWorkId === undefined &&
        acpLaunchSpecFor(child.provider)?.dialect.inTurnBackgroundExecute === true
    )
}

/** A terminal pane with no row yet (not restored) proves nothing, but a chat lives in this process:
 *  with no row its tasks are gone. A row that names another turn ends the wait. */
export function rowsShowWait(
  rows: readonly AgentStatusIpcPayload[],
  wait: { since: number; chat?: true }
): boolean {
  return rows.length === 0
    ? !wait.chat
    : rows.some((row) => agentBackgroundWait(row)?.since === wait.since)
}

/** The report deps that read background waits from this host's status rows. */
export function backgroundWaitReportDeps(
  rows: StatusRows & ChildWorkRows = agentHookServer
): Pick<
  WorkerTurnStopReportDeps,
  | 'chatWaitsOnBackground'
  | 'chatRunsInTurnBackgroundCommand'
  | 'backgroundStopRequestedSince'
  | 'onBackgroundStopRequested'
  | 'bindPendingFallback'
> {
  let hasPendingFallback: ((paneKey: string) => boolean) | undefined
  return {
    chatWaitsOnBackground: (sessionId) =>
      chatWaitsOnBackground(rows, sessionId, hasPendingFallback),
    chatRunsInTurnBackgroundCommand: (sessionId) =>
      chatRunsInTurnBackgroundCommand(rows, sessionId),
    backgroundStopRequestedSince,
    onBackgroundStopRequested,
    bindPendingFallback: (fn) => {
      hasPendingFallback = fn
    }
  }
}
