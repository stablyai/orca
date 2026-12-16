import type { OrchestrationPartyLocationResult } from '../../../../shared/orchestration/orchestration-caller-status'
import {
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { FederatedDispatchRow } from '../db/orchestration-records'
import { readMessageSenderDispatch } from '../db/messages/message-sender-dispatch'
import { resolveOrchestrationParty } from './orchestration-party'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { OrchestrationError } from '../orchestration-error'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../shared/orchestration/orchestration-session-caller-codes'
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
  if (address.startsWith('dispatch:')) {
    return locateDispatchAssignee(address.slice('dispatch:'.length), deps)
  }
  const remoteSender = locateRemoteMessageSender(address, deps.db, messageIds)
  if (remoteSender) {
    return remoteSender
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
    ? locateTerminal(party.terminalHandle, deps, messageIds)
    : { location: null, lost: 'terminal' }
}

function locateRemoteMessageSender(
  address: string,
  db: OrchestrationDb | null,
  messageIds: readonly string[]
): OrchestrationPartyLocationResult | null {
  if (!db || messageIds.length === 0) {
    return null
  }
  for (const messageId of messageIds) {
    const message = db.getMessageById(messageId)
    if (message?.from_handle !== address) {
      continue
    }
    const dispatchId = readMessageSenderDispatch(db, messageId)?.dispatchId
    if (!dispatchId) {
      continue
    }
    const remote = getRemoteDispatch(db, dispatchId)
    if (remote) {
      return { location: null, pairedServer: remote.environment_id }
    }
    const federated = db.getFederatedDispatch(dispatchId)
    if (federated) {
      return locateFederatedDispatch(federated)
    }
  }
  return null
}

/** Recover previous-run handles through the pane recorded on their sent mail. */
function locateTerminal(
  handle: string,
  deps: PartyLocationDeps,
  messageIds: readonly string[]
): OrchestrationPartyLocationResult {
  if (deps.terminalPaneKey(handle) !== null) {
    return { location: { kind: 'terminal', handle } }
  }
  for (const messageId of messageIds) {
    const message = deps.db?.getMessageById(messageId)
    const paneKey = message?.from_handle === handle ? message.sender_pane_key : null
    const live = paneKey ? deps.terminalHandleForPaneKey(paneKey) : null
    if (live) {
      return { location: { kind: 'terminal', handle: live } }
    }
  }
  return { location: null, lost: 'terminal' }
}

/** Only an ordinary remote terminal opens directly. */
function locateFederatedDispatch(
  federated: FederatedDispatchRow
): OrchestrationPartyLocationResult {
  const handle = federated.remote_terminal_handle
  if (!handle || isStructuredWorkerHandle(handle) || parseOrcaSessionAddress(handle)) {
    return { location: null, pairedServer: federated.environment_id }
  }
  return { location: { kind: 'terminal', handle, environmentId: federated.environment_id } }
}

/** Resolve assignee pane, handle, remote attachment or placed worker; absence at a federated Run home never proves worker exit. */
function locateDispatchAssignee(
  dispatchId: string,
  deps: PartyLocationDeps
): OrchestrationPartyLocationResult {
  const dispatch = deps.db?.getDispatchContextById(dispatchId)
  const federated = dispatch ? deps.db?.getFederatedDispatch(dispatchId) : undefined
  if (federated) {
    return locateFederatedDispatch(federated)
  }
  if (dispatch?.assignee_orca_session_id) {
    return locateSession(dispatch.assignee_orca_session_id, deps.records)
  }
  const remote = dispatch ? undefined : deps.db?.getRemoteDispatchAttachment(dispatchId)
  const paneKey = dispatch?.assignee_pane_key ?? remote?.pane_key
  const handle =
    (paneKey ? deps.terminalHandleForPaneKey(paneKey) : null) ??
    dispatch?.assignee_handle ??
    remote?.terminal_handle ??
    (dispatch ? startingWorkerHandle(dispatchId, deps.db) : null)
  if (handle && !handle.startsWith('dispatch:')) {
    return locateOrchestrationParty(handle, deps)
  }
  // One a paired server owns is recorded here without its location: only that server knows it.
  const owned = !dispatch && !remote && deps.db ? getRemoteDispatch(deps.db, dispatchId) : undefined
  return owned ? { location: null, pairedServer: owned.environment_id } : { location: null }
}

/** A starting worker gets its assignee only at hand-over; its placed terminal or chat is recorded first. */
function startingWorkerHandle(dispatchId: string, db: OrchestrationDb | null): string | null {
  const worker = db?.getWorkerDispatch(dispatchId)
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
    if (records.isSessionUnreadable?.(orcaSessionId)) {
      return { location: null }
    }
    if (!records.getRecord(orcaSessionId)) {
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
