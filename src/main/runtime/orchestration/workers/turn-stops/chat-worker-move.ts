import { isDeepStrictEqual } from 'node:util'
import type {
  AccountMove,
  WorkerMove
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { reportChatWorkerStop } from './chat-worker-provider-death'
import { chatWorkerRemoteAttachment } from './worker-turn-failure-settlement'
import { workerTurnStopDispatchId, type WorkerTurnStopReportDeps } from './worker-turn-stop-report'

function assignment(db: OrchestrationDb | null, sessionId: string) {
  if (!db) {
    return null
  }
  const locals = chatWorkerDispatches(sessionId, db)
  if (locals.length > 1) {
    return false
  }
  const local = locals[0]
  const remote = local ? null : chatWorkerRemoteAttachment(sessionId, db)
  const target = local ? { kind: 'local' as const, dispatch: local.dispatch } : remote?.target
  if (!target) {
    return null
  }
  const id = workerTurnStopDispatchId(target)
  const state =
    target.kind === 'local'
      ? db.workerDispatches.getWorkerDispatch(id)?.state
      : target.attachment.state
  if (state !== undefined && state !== 'ready') {
    return false
  }
  const from = local?.from ?? remote!.worker
  const assignee =
    target.kind === 'local'
      ? [
          target.dispatch.assignee_handle,
          target.dispatch.assignee_pane_key,
          target.dispatch.assignee_orca_session_id,
          target.dispatch.process_incarnation,
          target.dispatch.consumer_generation
        ]
      : [
          target.attachment.terminal_handle,
          target.attachment.pane_key,
          target.attachment.process_incarnation,
          target.attachment.consumer_generation
        ]
  return {
    target,
    key: {
      id,
      from,
      assignee,
      kind: target.kind,
      state
    }
  }
}

type Pending = { operationId: string; refusal?: () => void }

export class ChatWorkerMoves {
  private readonly pending = new Map<string, Pending>()

  begin(input: AccountMove, deps: WorkerTurnStopReportDeps): WorkerMove | null {
    const { record, operationId, turn } = input
    const {
      sessionId,
      lease: { runtimeFence: fence }
    } = record
    const db = deps.getDb()
    const initial = assignment(db, sessionId)
    if (initial === false || this.pending.has(sessionId)) {
      return null
    }
    const pending: Pending = { operationId }
    if (initial && turn) {
      this.pending.set(sessionId, pending)
    }
    const current = () => {
      const active = deps.getDb()
      if ((db && active !== db) || active?.isClosed) {
        return false
      }
      const latest = assignment(active, sessionId)
      return latest === null
        ? initial === null
        : !!latest && !!initial && isDeepStrictEqual(initial.key, latest.key)
    }
    const interrupted = () => {
      if (db && initial && turn && current()) {
        reportChatWorkerStop(
          db,
          initial.target,
          initial.key.from,
          { sessionId, interruptedTurn: turn.turnId },
          deps
        )
      }
    }
    return {
      assigned: !!initial,
      lateRefusal: initial?.target.kind === 'remote' ? interrupted : undefined,
      current,
      finish: (result, status) => {
        if (this.pending.get(sessionId) !== pending) {
          return
        }
        this.pending.delete(sessionId)
        if (
          !initial ||
          !db ||
          result.outcome !== 'interrupted-without-resume' ||
          status === 'silent'
        ) {
          return
        }
        if (
          status === 'interrupted' ||
          (status === 'refused' && initial.target.kind === 'remote')
        ) {
          interrupted()
          return
        }
        if (!current()) {
          return
        }
        if (result.exitProven && status === 'lost') {
          reportChatWorkerStop(
            db,
            initial.target,
            initial.key.from,
            {
              sessionId,
              fence,
              moveTurn: initial.target.kind === 'remote' ? turn?.turnId : undefined,
              reason: 'the interrupted chat could not resume after switching accounts'
            },
            deps
          )
        } else if (status === 'refused') {
          pending.refusal?.()
        }
      }
    }
  }

  forward(
    request: StructuredAgentSessionRequestFailure,
    escalate: (failure: StructuredAgentSessionRequestFailure) => void,
    bot: (failure: StructuredAgentSessionRequestFailure) => void
  ) {
    const { clientMessageId, workerRefusal, ...failure } = request
    const pending =
      clientMessageId && request.kind === 'refused-send' && this.pending.get(request.sessionId)
    const moveOwned = !!pending && pending.operationId === clientMessageId
    if (pending && moveOwned) {
      pending.refusal ??= () => escalate(failure)
    } else if (workerRefusal) {
      workerRefusal()
    } else {
      escalate(failure)
    }
    // A bot reads a refused send by its message id; the account move reports its own send.
    bot(clientMessageId && !moveOwned ? { ...failure, clientMessageId } : failure)
  }
}
