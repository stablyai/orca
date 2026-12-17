import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { attemptStructuredAgentSessionSend } from './structured-agent-session-send-attempt'
import {
  findStructuredAgentSessionPendingSend,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'
import {
  beginSend,
  finish,
  handBack,
  handBackRefused,
  retainUnconfirmed,
  runtimes,
  settleRecorded,
  type StructuredAgentSessionSent
} from './structured-agent-session-send-runtime'

async function attempt(entry: StructuredAgentSessionPendingSend): Promise<void> {
  const runtime = runtimes.get(entry.clientMessageId)
  if (!runtime) {
    return
  }
  const outcome = await attemptStructuredAgentSessionSend({
    entry,
    target: runtime.target,
    reconcile: runtime.activity.settle,
    beforeIssue: () => {
      runtime.activity.issue()
      updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, {
        issued: true
      })
    },
    abandoned: () => runtime.abort.signal.aborted || runtimes.get(entry.clientMessageId) !== runtime
  })
  const current = findStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId)
  if (!outcome || !current || current.phase === 'recorded') {
    return
  }
  // The deadline released the caller and FIFO. Only a definitive refusal lets
  // this recording acquire a new retry settlement. The RPC still owns its target.
  if (
    current.audio &&
    current.phase === 'unconfirmed' &&
    (outcome.kind === 'not-sent' ||
      (outcome.kind === 'answered' && outcome.evidence.kind === 'not-recorded'))
  ) {
    const { promise: settlement, resolve } =
      Promise.withResolvers<Awaited<typeof runtime.settlement>>()
    runtimes.set(current.clientMessageId, { ...runtime, settlement, resolve })
  }
  if (outcome.kind === 'not-sent') {
    handBack(current, outcome.parts)
  } else if (outcome.kind === 'held') {
    // Its chat draws it from the shared host's held messages until the host records it.
    finish(current, 'recorded', undefined, 'dispatched')
  } else if (outcome.evidence.kind === 'recorded') {
    settleRecorded(current, outcome.submission, 'reply', outcome.cursor)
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
  const sent = beginSend(entry, target, undefined, attempt)
  void attempt(entry)
  return sent
}
