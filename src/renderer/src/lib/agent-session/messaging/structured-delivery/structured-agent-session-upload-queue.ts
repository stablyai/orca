import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { uploadFailureReasonFromError } from '@/store/native-chat/drafts/native-chat-staged-upload-failure'
import {
  findStructuredAgentSessionPendingSend,
  structuredAgentSessionSendOut,
  updateStructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import type {
  StructuredAgentSessionSendInput,
  StructuredAgentSessionReservedSend
} from './structured-agent-session-send-slot'
import type { StructuredAgentSessionSendOutcome } from './structured-agent-session-send-runtime'

/** Fail an upload attempt if zero byte progress arrives for this long. */
export const UPLOAD_STALL_TIMEOUT_MS = 30_000

const sessionSendChains = new Map<string, Promise<void>>()

export function shouldChainStructuredAgentSessionSend(
  input: Pick<StructuredAgentSessionSendInput, 'sessionId' | 'prepareAttachments'>
): boolean {
  return Boolean(
    input.prepareAttachments ||
    sessionSendChains.has(input.sessionId) ||
    structuredAgentSessionSendOut(input.sessionId)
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
  prepare: StructuredAgentSessionReservedSend['prepare']
  send: (target: RuntimeClientTarget) => unknown
}

export type ChainedSendControls = {
  retry?: () => void
  cancel?: (reason: 'dismiss' | 'stop' | 'drop') => void
}

/** Chain active RPC dispatches in FIFO order; uploads wait only for their own files before joining. */
export function enqueueChainedSend(
  input: StructuredAgentSessionSendInput & { target: RuntimeClientTarget },
  reservation: ChainedSendReservation,
  registerControls: (controls: ChainedSendControls) => void
): void {
  input.onCreated?.(reservation.clientMessageId)
  reservation.legacy()

  if (!input.prepareAttachments) {
    const predecessor = claimStructuredAgentSessionSendChain(input.sessionId, reservation.outcome)
    void (predecessor ?? Promise.resolve()).then(() => {
      if (!reservation.active()) {
        return
      }
      reservation.send(input.target)
    })
    return
  }

  const prepareAttachments = input.prepareAttachments
  const preserveCommitted = () => {
    const snapshot = prepareAttachments.committedAudio?.(input.sessionId)
    if (snapshot) {
      reservation.prepare({ ...input, ...snapshot })
    }
  }
  let attemptId = 0
  let activeAbort: AbortController | null = null
  let stallTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (stallTimer !== null) {
      clearTimeout(stallTimer)
      stallTimer = null
    }
  }

  const clearAttempt = (reason?: string): void => {
    clearTimer()
    if (activeAbort) {
      const abort = activeAbort
      activeAbort = null
      abort.abort(reason)
    }
  }

  void reservation.outcome.finally(() => {
    attemptId += 1
    clearAttempt('drop')
  })

  const runAttempt = (): void => {
    clearAttempt('retry')
    const currentAttempt = ++attemptId
    const attemptAbort = new AbortController()
    activeAbort = attemptAbort
    let ended = false

    const resetStallTimer = (): void => {
      clearTimer()
      stallTimer = setTimeout(() => {
        if (currentAttempt !== attemptId || ended || !reservation.active()) {
          return
        }
        ended = true
        stallTimer = null
        if (activeAbort === attemptAbort) {
          activeAbort = null
        }
        preserveCommitted()
        attemptAbort.abort('stalled')
        updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
          uploadState: 'failed',
          uploadFailureReason: 'stalled'
        })
      }, UPLOAD_STALL_TIMEOUT_MS)
    }

    resetStallTimer()

    void prepareAttachments(input, reservation.active, {
      onProgress: () => {
        if (currentAttempt === attemptId && !ended && reservation.active()) {
          resetStallTimer()
        }
      },
      signal: attemptAbort.signal
    }).then(
      async (prepared) => {
        if (currentAttempt !== attemptId || ended || !reservation.active()) {
          return
        }
        ended = true
        clearTimer()
        if (activeAbort === attemptAbort) {
          activeAbort = null
        }
        const dispatchQueuedAt = Date.now()
        const predecessor = claimStructuredAgentSessionSendChain(
          input.sessionId,
          reservation.outcome
        )
        await predecessor
        if (!reservation.active()) {
          return
        }
        if (!reservation.prepare({ ...prepared, skills: input.skills })) {
          return
        }
        updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
          dispatchQueuedAt,
          uploadState: undefined,
          uploadFailureReason: undefined
        })
        reservation.send(input.target)
      },
      (error) => {
        if (currentAttempt !== attemptId || ended || !reservation.active()) {
          return
        }
        ended = true
        attemptId += 1
        clearTimer()
        if (activeAbort === attemptAbort) {
          activeAbort = null
        }
        preserveCommitted()
        if (!attemptAbort.signal.aborted) {
          attemptAbort.abort('failed')
        }
        updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
          uploadState: 'failed',
          uploadFailureReason: uploadFailureReasonFromError(error)
        })
      }
    )
  }

  registerControls({
    retry: () => {
      const current = findStructuredAgentSessionPendingSend(
        input.sessionId,
        reservation.clientMessageId
      )
      if (!current || current.uploadState !== 'failed') {
        return
      }
      updateStructuredAgentSessionPendingSend(input.sessionId, reservation.clientMessageId, {
        uploadState: 'uploading',
        uploadFailureReason: undefined
      })
      runAttempt()
    },
    cancel: (reason) => {
      attemptId += 1
      if (reason === 'stop') {
        preserveCommitted()
      }
      clearAttempt(reason)
    }
  })

  runAttempt()
}
