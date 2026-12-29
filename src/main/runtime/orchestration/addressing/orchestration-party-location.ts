import type { OrchestrationPartyLocationResult } from '#shared/orchestration/orchestration-caller-status'
import {
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { isTerminalHandle } from '#shared/terminal/terminal-handle-prefix'
import type { OrchestrationDb } from '../db/orchestration-db'
import { resolveOrchestrationParty } from './orchestration-party'
import { readMessageSenderDispatch } from '../db/messages/message-sender-dispatch'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../db/remote-owned/remote-run-links'
import { OrchestrationError } from '../orchestration-error'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '#shared/orchestration/orchestration-session-caller-codes'
import {
  lineageLiveSession,
  type AgentSessionRecordReader
} from './session-lineage/structured-session-lineage'

type PartyLocationDeps = {
  db: OrchestrationDb | null
  records: AgentSessionRecordReader | null
  /** Non-null only for a handle this runtime issued. */
  terminalPaneKey: (handle: string) => string | null
  terminalHandleForPaneKey: (paneKey: string) => string | null
}

/** Locate through sender provenance in these messageIds, which survives handle reissue. */
export function locateOrchestrationParty(
  address: string,
  deps: PartyLocationDeps,
  messageIds: readonly string[] = []
): OrchestrationPartyLocationResult {
  const { db } = deps
  const pairedServer = (id: string, mail?: { runId: string; taskId: string }) => {
    const owned = db && getRemoteDispatch(db, id)
    if (!owned || (mail && (owned.run_id !== mail.runId || owned.task_id !== mail.taskId))) {
      return
    }
    const link = getRemoteRunLink(db, owned.conversation_id)
    // Imported mail can only route through the original, still-open pairing.
    if (
      mail &&
      (link?.state !== 'open' ||
        link.environment_id !== owned.environment_id ||
        link.run_id !== owned.run_id ||
        !link.peer_fingerprint)
    ) {
      return
    }
    return {
      location: null,
      pairedServer: owned.environment_id,
      ...(link?.peer_fingerprint ? { pairedServerFingerprint: link.peer_fingerprint } : {})
    }
  }
  if (address.startsWith('dispatch:')) {
    const id = address.slice('dispatch:'.length)
    const assignee = locateDispatchAssignee(id, deps)
    if (typeof assignee !== 'string') {
      return assignee ?? pairedServer(id) ?? { location: null }
    }
    address = assignee
    messageIds = []
  }
  let party: ReturnType<typeof resolveOrchestrationParty>
  try {
    party = resolveOrchestrationParty(address, deps.db)
  } catch (error) {
    // Missing worker routing does not prove its conversation record was deleted.
    if (error instanceof OrchestrationError && error.code === CODES.notLive) {
      return { location: null }
    }
    throw error
  }
  if (party.orcaSessionId) {
    return locateSession(party.orcaSessionId, deps.records)
  }
  return party.terminalHandle
    ? locateTerminal(party.terminalHandle, deps, messageIds, pairedServer)
    : { location: null, lost: 'terminal' }
}

/** Recover previous-run handles through the pane recorded on their sent mail. */
function locateTerminal(
  handle: string,
  deps: PartyLocationDeps,
  messageIds: readonly string[],
  pairedServer: (
    id: string,
    mail: { runId: string; taskId: string }
  ) => OrchestrationPartyLocationResult | undefined
): OrchestrationPartyLocationResult {
  if (deps.terminalPaneKey(handle) !== null) {
    return { location: { kind: 'terminal', handle } }
  }
  let paired: OrchestrationPartyLocationResult | undefined
  const { db } = deps
  for (const messageId of messageIds) {
    const message = db?.inbox.getMessageById(messageId)
    if (!db || message?.from_handle !== handle) {
      continue
    }
    const paneKey = message.sender_pane_key
    const live = paneKey ? deps.terminalHandleForPaneKey(paneKey) : null
    if (live) {
      return { location: { kind: 'terminal', handle: live } }
    }
    const worker = !paneKey && isTerminalHandle(handle) && readMessageSenderDispatch(db, messageId)
    if (!worker) {
      continue
    }
    const server = pairedServer(worker.dispatchId, { runId: message.run_id, taskId: worker.taskId })
    if (
      paired &&
      server &&
      (paired.pairedServer !== server.pairedServer ||
        paired.pairedServerFingerprint !== server.pairedServerFingerprint)
    ) {
      // Conflicting servers rule out a redirect, but a later message may name a live local pane.
      paired = { location: null }
    }
    paired ??= server
  }
  return paired ?? { location: null, lost: 'terminal' }
}

/** A handle needs normal party resolution. Only an absent local assignment can belong to a paired server. */
function locateDispatchAssignee(
  dispatchId: string,
  deps: PartyLocationDeps
): OrchestrationPartyLocationResult | string | undefined {
  const dispatch = deps.db?.dispatches.getDispatchContextById(dispatchId)
  // A worker started on a paired server runs there; only an ordinary remote terminal opens directly.
  const federated = dispatch
    ? deps.db?.federatedDispatches.getFederatedDispatch(dispatchId)
    : undefined
  if (federated) {
    const remoteHandle = federated.remote_terminal_handle
    if (
      !remoteHandle ||
      isStructuredWorkerHandle(remoteHandle) ||
      parseOrcaSessionAddress(remoteHandle)
    ) {
      return {
        location: null,
        pairedServer: federated.environment_id,
        ...(federated.peer_fingerprint
          ? { pairedServerFingerprint: federated.peer_fingerprint }
          : {})
      }
    }
    return {
      location: {
        kind: 'terminal',
        handle: remoteHandle,
        environmentId: federated.environment_id,
        ...(federated.peer_fingerprint ? { peerFingerprint: federated.peer_fingerprint } : {})
      }
    }
  }
  if (dispatch?.assignee_orca_session_id) {
    return locateSession(dispatch.assignee_orca_session_id, deps.records)
  }
  const remote = dispatch
    ? undefined
    : deps.db?.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  const paneKey = dispatch?.assignee_pane_key ?? remote?.pane_key
  const handle =
    (paneKey ? deps.terminalHandleForPaneKey(paneKey) : null) ??
    dispatch?.assignee_handle ??
    remote?.terminal_handle ??
    (dispatch ? startingWorkerHandle(dispatchId, deps.db) : null)
  if (handle && !handle.startsWith('dispatch:')) {
    return handle
  }
  return dispatch || remote ? { location: null } : undefined
}

/** A starting worker gets its assignee only at hand-over; its placed terminal or chat is recorded first. */
function startingWorkerHandle(dispatchId: string, db: OrchestrationDb | null): string | null {
  const worker = db?.workerDispatches.getWorkerDispatch(dispatchId)
  return worker?.state === 'starting' ? worker.agent_terminal_handle : null
}

function locateSession(
  orcaSessionId: OrcaSessionId,
  records: AgentSessionRecordReader | null
): OrchestrationPartyLocationResult {
  if (!records) {
    return { location: null }
  }
  let record
  try {
    const known = records.getRecord(orcaSessionId)
    // A moved chat's copy can't be written but opens, and then says where the chat goes on.
    if (records.isSessionUnreadable?.(orcaSessionId) && !known?.chatMove) {
      return { location: null }
    }
    if (!known) {
      return { location: null, lost: 'chat' }
    }
    record = lineageLiveSession(records, orcaSessionId)
  } catch {
    return { location: null }
  }
  return record
    ? {
        location: {
          kind: 'chat',
          sessionId: record.sessionId,
          worktreeId: record.location.workspaceId
        }
      }
    : { location: null }
}
