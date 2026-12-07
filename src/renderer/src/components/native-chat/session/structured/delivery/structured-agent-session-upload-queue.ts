import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  findStructuredAgentSessionPendingSend,
  updateStructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'
import type { StructuredAgentSessionSendInput } from './structured-agent-session-send-slot'
import type { StructuredAgentSessionSendOutcome } from './structured-agent-session-send-runtime'

const sessionUploadChains = new Map<string, Promise<void>>()

export function clearStructuredAgentSessionUploadChain(sessionId: string): void {
  sessionUploadChains.delete(sessionId)
}

export type UploadQueueReservation = {
  clientMessageId: string
  outcome: Promise<StructuredAgentSessionSendOutcome>
  legacy: () => void
  active: () => boolean
  prepare: (
    input: Pick<StructuredAgentSessionSendInput, 'text' | 'attachments' | 'skills'>
  ) => boolean
  send: (target: RuntimeClientTarget) => unknown
}

/** Chain an upload-waiting send behind any earlier upload-waiting send so host dispatch preserves FIFO order. */
export function enqueueUploadWaitingSend(
  input: StructuredAgentSessionSendInput & { target: RuntimeClientTarget },
  reservation: UploadQueueReservation,
  registerRetry: (retry: () => void) => void
): void {
  input.onCreated?.(reservation.clientMessageId)
  reservation.legacy()
  const predecessor = sessionUploadChains.get(input.sessionId) ?? Promise.resolve()
  const tail = Promise.all([predecessor, reservation.outcome]).then(() => undefined)
  sessionUploadChains.set(input.sessionId, tail)
  void tail.finally(() => {
    if (sessionUploadChains.get(input.sessionId) === tail) {
      sessionUploadChains.delete(input.sessionId)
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
        updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
          uploadState: undefined
        })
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
