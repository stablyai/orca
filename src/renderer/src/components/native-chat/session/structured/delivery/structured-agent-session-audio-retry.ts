import type * as SendRuntime from './structured-agent-session-send-runtime'
import { claimStructuredAgentSessionSendChain } from './structured-agent-session-upload-queue'
import type { AgentSessionWriteNoticePart } from '../../../../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import {
  findStructuredAgentSessionPendingSend,
  currentAudioReaders,
  publishStructuredAgentSessionSends,
  structuredAgentSessionSendsHeld,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'

/**
 * A recording the host did not accept is not text the composer can take back: keep its audio in
 * memory as a failed send, with Retry and Discard. It keeps its id and its place in the chat's
 * send order, so a retry cannot duplicate it or let later sends overtake it.
 */
export function holdAudioForRetry(
  {
    runtimes,
    reservations,
    beginSend
  }: Pick<typeof SendRuntime, 'runtimes' | 'reservations' | 'beginSend'>,
  entry: StructuredAgentSessionPendingSend,
  notice: readonly AgentSessionWriteNoticePart[] | null
): boolean {
  const runtime = runtimes.get(entry.clientMessageId)
  const redispatch = runtime?.redispatch
  if (!runtime || !redispatch) {
    return false
  }
  const { clientMessageId, sessionId } = entry
  const { target, resolve, settlement } = runtime
  // Only a deadline releases the original FIFO slot. Ordinary refusals still
  // own it, so claiming again there would make the retry wait on itself.
  const predecessor =
    entry.phase === 'unconfirmed'
      ? claimStructuredAgentSessionSendChain(
          sessionId,
          settlement.then((result) => result.outcome)
        )
      : undefined
  runtime.activity.settle(false)
  clearTimeout(runtime.deadline)
  runtimes.delete(clientMessageId)
  const discard = (): void => {
    reservations.delete(clientMessageId)
    updateStructuredAgentSessionPendingSend(sessionId, clientMessageId, null)
    resolve({ outcome: 'dropped' })
  }
  reservations.set(clientMessageId, {
    settlement,
    // Only an explicit Discard (or the chat closing) gives the recording up; Stop and teardown keep it.
    stop: (reason = 'stop') => {
      if (reason === 'dismiss') {
        discard()
      }
    },
    drop: discard,
    resolveHeld: resolve,
    retry: async () => {
      if (predecessor) {
        await predecessor
        // Discard, journal reconciliation or another Retry may have won while waiting.
        if (reservations.get(clientMessageId)?.settlement !== settlement) {
          return
        }
      }
      const current = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
      if (
        !current ||
        current.uploadState !== 'failed' ||
        structuredAgentSessionSendsHeld(sessionId)
      ) {
        return
      }
      const { audioAdmitted, audioSelection } = currentAudioReaders(current)
      const selection = audioSelection?.()
      reservations.delete(clientMessageId)
      const next: StructuredAgentSessionPendingSend = {
        ...current,
        audioAdmitted,
        audioSelection,
        ...(selection && {
          options: selection.options,
          selection: selection.selection,
          optionsAgent: selection.optionsAgent
        }),
        uploadState: undefined,
        uploadFailureReason: undefined,
        issued: false,
        queuedAt: Date.now()
      }
      updateStructuredAgentSessionPendingSend(sessionId, clientMessageId, next)
      publishStructuredAgentSessionSends(sessionId, { notice: null })
      void beginSend(next, target, undefined, redispatch).settlement.then(resolve)
      void redispatch(next)
    }
  })
  updateStructuredAgentSessionPendingSend(sessionId, clientMessageId, {
    uploadState: 'failed',
    uploadFailureReason: undefined,
    issued: false,
    phase: 'sending'
  })
  if (notice?.length) {
    publishStructuredAgentSessionSends(sessionId, { notice: agentSessionWriteNoticeText(notice) })
  }
  return true
}
