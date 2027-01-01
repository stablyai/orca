import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
  retainUnconfirmed,
  runtimes,
  settleRecorded,
  type StructuredAgentSessionSent
} from './structured-agent-session-send-runtime'

export type LostSendCheckOptions = {
  backendLost?: boolean
  onRelease?: () => void
}

type ReturnSendIfLost = (
  sessionId: string,
  clientMessageId: string,
  target: RuntimeClientTarget,
  options?: LostSendCheckOptions
) => boolean | void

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
    beforeIssue: () => {
      runtime.activity.issue()
      updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, {
        issued: true
      })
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
    const lateBackendLoss = Boolean(outcome.backendLost) && !runtimes.has(entry.clientMessageId)
    retainUnconfirmed(current, outcome.backendLost)
    if (lateBackendLoss && !entry.callerKeepsText) {
      returnSendIfLost?.(current.sessionId, current.clientMessageId, runtime.target, {
        backendLost: true
      })
    }
  }
}

type DispatchedStructuredAgentSessionSend = StructuredAgentSessionSent & {
  chainDone: Promise<void>
}

export function dispatchStructuredAgentSessionSend(
  entry: StructuredAgentSessionPendingSend,
  target: RuntimeClientTarget
): DispatchedStructuredAgentSessionSend {
  const sent = beginSend(entry, target)
  const { promise: chainDone, resolve: releaseChain } = Promise.withResolvers<void>()
  void sent.settlement.then(({ outcome, backendLost }) => {
    // A caller that keeps the text has already heard 'unconfirmed', so a return would only drop it from the chat.
    if (
      outcome === 'unconfirmed' &&
      !entry.callerKeepsText &&
      returnSendIfLost?.(entry.sessionId, entry.clientMessageId, target, {
        backendLost,
        onRelease: releaseChain
      })
    ) {
      return
    }
    releaseChain()
  })
  void attempt(entry)
  return { ...sent, chainDone }
}
