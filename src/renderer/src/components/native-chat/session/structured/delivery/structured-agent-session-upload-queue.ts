import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  findStructuredAgentSessionPendingSend,
  structuredAgentSessionHasUploadWaitingSend,
  structuredAgentSessionSendOut,
  updateStructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'
import type { StructuredAgentSessionSendInput } from './structured-agent-session-send-slot'
import type { StructuredAgentSessionSendOutcome } from './structured-agent-session-send-runtime'

const sessionSendChains = new Map<string, Promise<void>>()

export function shouldChainStructuredAgentSessionSend(
  input: Pick<StructuredAgentSessionSendInput, 'sessionId' | 'prepareAttachments'>
): boolean {
  return Boolean(
    input.prepareAttachments ||
    sessionSendChains.has(input.sessionId) ||
    structuredAgentSessionSendOut(input.sessionId) ||
    structuredAgentSessionHasUploadWaitingSend(input.sessionId)
  )
}

export function clearStructuredAgentSessionSendChain(sessionId: string): void {
  sessionSendChains.delete(sessionId)
}

/** Track an outcome in the session's FIFO send chain and return any predecessor tail to wait on. */
export function claimStructuredAgentSessionSendChain(
  sessionId: string,
  outcome: Promise<StructuredAgentSessionSendOutcome>
): Promise<void> | undefined {
  const predecessor = sessionSendChains.get(sessionId)
  const tail = Promise.all([predecessor ?? Promise.resolve(), outcome]).then(() => undefined)
  sessionSendChains.set(sessionId, tail)
  void tail.finally(() => {
    if (sessionSendChains.get(sessionId) === tail) {
      sessionSendChains.delete(sessionId)
    }
  })
  return predecessor
}

export type ChainedSendReservation = {
  clientMessageId: string
  outcome: Promise<StructuredAgentSessionSendOutcome>
  legacy: () => void
  active: () => boolean
  prepare: (
    input: Pick<StructuredAgentSessionSendInput, 'text' | 'attachments' | 'skills'>
  ) => boolean
  send: (target: RuntimeClientTarget) => unknown
}

/** Chain a send behind any earlier in-flight or upload-waiting send so host dispatch preserves FIFO order. */
export function enqueueChainedSend(
  input: StructuredAgentSessionSendInput & { target: RuntimeClientTarget },
  reservation: ChainedSendReservation,
  registerRetry: (retry: () => void) => void
): void {
  input.onCreated?.(reservation.clientMessageId)
  reservation.legacy()
  const predecessor = sessionSendChains.get(input.sessionId) ?? Promise.resolve()
  const tail = Promise.all([predecessor, reservation.outcome]).then(() => undefined)
  sessionSendChains.set(input.sessionId, tail)
  void tail.finally(() => {
    if (sessionSendChains.get(input.sessionId) === tail) {
      sessionSendChains.delete(input.sessionId)
    }
  })

  const runAttempt = (): void => {
    const preparedPromise = input.prepareAttachments
      ? input.prepareAttachments(input, reservation.active).then((prepared) => {
          if (!reservation.active()) {
            return false
          }
          return reservation.prepare({ ...prepared, skills: input.skills })
        })
      : Promise.resolve(true)
    void preparedPromise.then(
      async (ready) => {
        if (!ready) {
          return
        }
        await predecessor
        if (!reservation.active()) {
          return
        }
        if (input.prepareAttachments) {
          updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
            uploadState: undefined
          })
        }
        reservation.send(input.target)
      },
      () => {
        if (!reservation.active()) {
          return
        }
        updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
          uploadState: 'failed'
        })
      }
    )
  }

  registerRetry(() => {
    const current = findStructuredAgentSessionPendingSend(
      input.sessionId,
      reservation.clientMessageId
    )
    if (!current || current.uploadState !== 'failed') {
      return
    }
    updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
      uploadState: 'uploading'
    })
    runAttempt()
  })
  runAttempt()
}
