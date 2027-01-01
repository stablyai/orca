import { getAgentRowConversationName } from '../../../../../shared/agent-status/presentation/agent-row-conversation-name'
import type { WorkerGui } from '../../../../../shared/orchestration/workers/worker-gui'
import { resolveLineageRunningSession } from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  DispatchContextRow,
  RemoteDispatchAttachmentRow
} from '../../db/orchestration-records'
import { senderParty } from './agent-message-sender'
import {
  observeOrchestrationSender,
  readGeneratedTitlesEnabled,
  type SenderNamingSources,
  type TerminalSenderNaming
} from './orchestration-sender-name'
import type { RuntimeSenderNameDeps } from './runtime-orchestration-sender-names'

/** What naming a worker's GUI needs from the sender-name runtime. */
export type WorkerGuiLookup = {
  deps: RuntimeSenderNameDeps
  sources: () => SenderNamingSources
  terminalNaming: (handle: string) => TerminalSenderNaming | null
}

/** What the Orca GUI shows for a worker now: its tab/chat label and the target the GUI opens.
 *  Explicitly empty when this Orca has no live tab or chat for it (paired server, closed, identity changed). */
export function workerGuiOf(dispatchId: string, lookup: WorkerGuiLookup): WorkerGui {
  const db = lookup.deps.getDb()
  if (!db) {
    return { label: null, target: null }
  }
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (dispatch) {
    // A paired server's worker has no tab or chat in this Orca's GUI.
    return db.federatedDispatches.getFederatedDispatch(dispatchId)
      ? { label: null, target: null }
      : localWorkerGui(db, dispatch, lookup)
  }
  // A worker this Orca runs for another Orca's home has no Dispatch context here, only its attachment.
  const attachment = db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  return attachment ? attachedWorkerGui(attachment, lookup) : { label: null, target: null }
}

function localWorkerGui(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  lookup: WorkerGuiLookup
): WorkerGui {
  const sources = lookup.sources()
  const observation = observeOrchestrationSender(
    senderParty(`dispatch:${dispatch.id}`, db),
    sources
  )
  if (observation.chat) {
    const sessionId = dispatch.assignee_orca_session_id
    const running = sessionId ? resolveLineageRunningSession(sources.records, sessionId) : null
    return {
      label: observation.chat.ownName || observation.chat.fallback,
      target:
        running?.kind === 'here'
          ? {
              kind: 'chat',
              sessionId: running.sessionId,
              worktreeId: running.record.location.workspaceId
            }
          : null
    }
  }
  const terminal = observation.terminal
  const handle = dispatch.assignee_handle
  if (!terminal || !handle) {
    return { label: null, target: null }
  }
  return {
    label: terminal.tab
      ? getAgentRowConversationName(
          terminal.tab,
          terminal.agent,
          sources.generatedTitlesEnabled,
          terminal.paneTitle,
          terminal.providerSessionId
        )
      : null,
    target: { kind: 'terminal', handle }
  }
}

function attachedWorkerGui(
  attachment: RemoteDispatchAttachmentRow,
  lookup: WorkerGuiLookup
): WorkerGui {
  const handle = attachment.terminal_handle
  if (!handle || !attachment.pane_key || !attachment.process_incarnation) {
    return { label: null, target: null }
  }
  const naming = lookup.terminalNaming(handle)
  if (
    !naming ||
    naming.paneKey !== attachment.pane_key ||
    naming.processIncarnation !== attachment.process_incarnation
  ) {
    return { label: null, target: null }
  }
  return {
    label: naming.tab
      ? getAgentRowConversationName(
          naming.tab,
          naming.agent,
          readGeneratedTitlesEnabled(lookup.deps.getStore()),
          naming.paneTitle,
          naming.providerSessionId
        )
      : null,
    target: { kind: 'terminal', handle }
  }
}
