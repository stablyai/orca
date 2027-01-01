import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { agentSessionWriteNotDoneParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import { attemptStructuredAgentSessionSend } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
import {
  findStructuredAgentSessionPendingSend,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  beginSend,
  finish,
  handBack,
  handBackRefused,
  reservations,
  retainUnconfirmed,
  runtimes,
  settleRecorded,
  STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS,
  type StructuredAgentSessionSendSettlement,
  type StructuredAgentSessionSent
} from './structured-agent-session-send-runtime'
import type { StructuredAgentSessionCreateSend } from './structured-agent-session-send-slot'

type ReturnSendIfLost = (
  sessionId: string,
  clientMessageId: string,
  target: RuntimeClientTarget
) => void

let returnSendIfLost: ReturnSendIfLost | undefined

// Registered by the app shell: it reads the app store, whose slices import this sender.
export function registerStructuredAgentSessionLostSendReturn(returnIfLost: ReturnSendIfLost): void {
  returnSendIfLost = returnIfLost
}

async function attempt(entry: StructuredAgentSessionPendingSend): Promise<void> {
  const runtime = runtimes.get(entry.clientMessageId)
  if (!runtime) {
    return
  }
  const outcome = await attemptStructuredAgentSessionSend({
    entry,
    target: runtime.target,
    reconcile: runtime.activity.settle,
    beforeIssue: (effectiveBody) => {
      if (entry.onIssued?.(effectiveBody) === false) {
        return false
      }
      runtime.activity.issue()
      updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, {
        issued: true
      })
      return true
    },
    abandoned: () => runtime.abort.signal.aborted || runtimes.get(entry.clientMessageId) !== runtime
  })
  const current = findStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId)
  if (!outcome || !current) {
    return
  }
  if (outcome.kind === 'not-sent') {
    handBack(current, outcome.parts)
  } else if (outcome.kind === 'held') {
    // Its chat draws it from the shared host's held messages until the host records it.
    finish(current, 'recorded', undefined, 'dispatched')
  } else if (outcome.evidence.kind === 'recorded') {
    settleRecorded(current, outcome.submission, {
      target: runtime.target,
      cursor: outcome.cursor,
      queuedState: outcome.queuedState
    })
  } else if (outcome.evidence.kind === 'not-recorded') {
    handBackRefused(current, outcome.evidence.failure)
  } else {
    retainUnconfirmed(current)
  }
}

export function dispatchStructuredAgentSessionSend(
  entry: StructuredAgentSessionPendingSend,
  target: RuntimeClientTarget
): StructuredAgentSessionSent {
  const sent = beginSend(entry, target)
  void sent.outcome.then((outcome) => {
    // A caller that keeps the text has already heard 'unconfirmed', so a return would only drop it from the chat.
    if (outcome === 'unconfirmed' && !entry.callerKeepsText) {
      returnSendIfLost?.(entry.sessionId, entry.clientMessageId, target)
    }
  })
  void attempt(entry)
  return sent
}

export function createStructuredAgentSessionCreateSend(
  current: StructuredAgentSessionPendingSend,
  target: RuntimeClientTarget,
  settleReservation: (result: StructuredAgentSessionSendSettlement) => void
): StructuredAgentSessionCreateSend | null {
  const remaining = STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS - (Date.now() - current.queuedAt)
  if (remaining <= 0) {
    const reservation = reservations.get(current.clientMessageId)
    if (reservation) {
      reservation.target = target
    }
    handBack(current, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
    settleReservation({ outcome: 'returned' })
    return null
  }
  reservations.delete(current.clientMessageId)
  const sending = beginSend(current, target, remaining)
  const activity = runtimes.get(current.clientMessageId)?.activity
  void sending.settlement.then(settleReservation)
  return {
    ...sending,
    message: { clientMessageId: current.clientMessageId, body: current.body },
    issue: (effectiveBody) => {
      if (!runtimes.has(current.clientMessageId)) {
        return false
      }
      if (current.onIssued?.(effectiveBody ?? current.body) === false) {
        return false
      }
      activity?.issue()
      updateStructuredAgentSessionPendingSend(current.sessionId, current.clientMessageId, {
        issued: true
      })
      return true
    },
    settle: (result) => {
      activity?.settle(false)
      const pending = findStructuredAgentSessionPendingSend(
        current.sessionId,
        current.clientMessageId
      )
      if (!pending || pending.phase === 'recorded') {
        return
      }
      if (result.kind === 'recorded') {
        settleRecorded(pending, result.submission, { target, cursor: result.cursor })
      } else if (result.kind === 'unconfirmed') {
        retainUnconfirmed(pending)
      } else if (result.failure) {
        handBackRefused(pending, result.failure)
      } else {
        handBack(pending, agentSessionWriteNotDoneParts('composer-send'))
      }
    }
  }
}
