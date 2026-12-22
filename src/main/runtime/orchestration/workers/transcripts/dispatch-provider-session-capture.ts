import { agentSessionProviderHandleChainHead } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { orchestrationTimestampToMs } from '../../../rpc/methods/orchestration/worker/output/worker-output'
import { recordDispatchProviderSession } from '../../db/dispatch-context/dispatch-provider-session'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { structuredWorkerSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { chatAssigneeSessionId } from '../lifecycle/chat-assignee'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'

type TerminalSessionRuntime = Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>
type SeenProviderSession = { id: string; seenAt: number }

/** Saves on the Dispatch the session its agent runs in, by the proof worker-read uses, and returns the
 *  saved one: the terminal or chat that shows it may close or take other work. */
export function captureDispatchProviderSession(args: {
  runtime: TerminalSessionRuntime
  db: OrchestrationDb
  dispatchId: string
  /** The handle an inspection just resolved, when it is not the recorded one. */
  terminalHandle?: string | null
}): string | null {
  const { runtime, db, dispatchId } = args
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return null
  }
  try {
    const worker = db.getWorkerDispatch(dispatchId)
    const handle = args.terminalHandle ?? worker?.agent_terminal_handle ?? dispatch.assignee_handle
    const attachedAt = orchestrationTimestampToMs(
      worker?.created_at ?? dispatch.dispatched_at ?? dispatch.created_at
    )
    // The chat it was assigned to, or the one Orca started it as; either way the /clear root.
    const chat =
      chatAssigneeSessionId(dispatch.assignee_handle) ??
      sessionIdFromStructuredWorkerIncarnation(dispatch.process_incarnation)
    const seen = chat
      ? readChatProviderSession(chat)
      : handle
        ? readTerminalProviderSession({ runtime, db, dispatchId, handle, attachedAt })
        : null
    const open = dispatch.status === 'pending' || dispatch.status === 'dispatched'
    const settledAt = open ? Infinity : orchestrationTimestampToMs(dispatch.completed_at ?? '')
    // Seen only before it attached or after it settled, a session is other work's in the same place.
    if (!seen || seen.seenAt < attachedAt || seen.seenAt > settledAt) {
      return dispatch.provider_session_id
    }
    if (seen.id !== dispatch.provider_session_id) {
      recordDispatchProviderSession(db, { dispatchId, providerSessionId: seen.id })
    }
    return seen.id
  } catch (error) {
    // Bookkeeping: it never fails the report or read that asked.
    console.warn('[orchestration] a provider session was not saved', dispatchId, error)
    return dispatch.provider_session_id
  }
}

/** The same for whichever open Dispatch the agent of a pane or chat works. */
export function captureOpenDispatchSession(args: {
  runtime: TerminalSessionRuntime
  db: OrchestrationDb
  paneKey: string
}): void {
  const { runtime, db, paneKey } = args
  const chat = chatPaneKeySessionId(paneKey)
  const open = chat
    ? chatWorkerDispatches(chat, db).map(({ dispatch }) => dispatch)
    : [db.getActiveDispatchForPane(paneKey)]
  for (const dispatch of open) {
    if (dispatch) {
      captureDispatchProviderSession({ runtime, db, dispatchId: dispatch.id })
    }
  }
}

/** A reused terminal or chat keeps its session, so only a turn there shows its new Dispatch runs in it. */
export function watchDispatchTurnSessions(
  runtime: TerminalSessionRuntime,
  getDb: () => OrchestrationDb | null
): (change: AgentPaneChange) => void {
  return (change) => {
    const db = change.kind === 'moved' ? getDb() : null
    if (db) {
      captureOpenDispatchSession({ runtime, db, paneKey: change.paneKey })
    }
  }
}

function readTerminalProviderSession(args: {
  runtime: TerminalSessionRuntime
  db: OrchestrationDb
  dispatchId: string
  handle: string
  attachedAt: number
}): SeenProviderSession | null {
  const { runtime, db, dispatchId, handle, attachedAt } = args
  const session = runtime.getExactWorkerProviderSession(handle, attachedAt)
  return session &&
    db.isObservedWorkerProcessCurrent({
      dispatchId,
      paneKey: session.paneKey,
      processIncarnation: session.processIncarnation
    })
    ? { id: session.providerSession.id, seenAt: session.observedAt }
    : null
}

function readChatProviderSession(rootSessionId: string): SeenProviderSession | null {
  const running = structuredWorkerSession({ sessionId: rootSessionId })
  if (running.kind !== 'here') {
    return null
  }
  const head = agentSessionProviderHandleChainHead(running.record.providerHandleChain)
  // The handle itself can be a transcript path (Pi), which a receipt must not carry.
  const history = structuredAgentRuntimeMetadata(running.record.provider)?.sessionHistory
  if (!head || !history) {
    return null
  }
  const turnAt = getStructuredAgentSessionHost()?.readStatusSummary(
    running.sessionId
  )?.statusStartedAt
  return { id: history.rowSessionId(head), seenAt: Math.max(head.observedAt, turnAt ?? 0) }
}
