import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { uploadFailureReasonFromError } from '@/store/native-chat/drafts/native-chat-staged-upload-failure'
import {
  findStructuredAgentSessionPendingSend,
  structuredAgentSessionSendOut,
  updateStructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import type { StructuredAgentSessionSendInput } from './structured-agent-session-send-slot'

/** Fail an upload attempt if zero byte progress arrives for this long. */
export const UPLOAD_STALL_TIMEOUT_MS = 30_000

/** Followers continue normally unless a backend-loss check returned an earlier message to the composer. */
export type StructuredAgentSessionChainResult = 'continue' | 'return-followers'

export type StructuredAgentSessionChainSignal = {
  readonly promise: Promise<StructuredAgentSessionChainResult>
  readonly resolve: (result: StructuredAgentSessionChainResult) => void
  readonly onDone: (listener: () => void) => void
}

export function createStructuredAgentSessionChainSignal(): StructuredAgentSessionChainSignal {
  let done = false
  let onDoneListener: (() => void) | undefined
  const { promise, resolve: resolvePromise } =
    Promise.withResolvers<StructuredAgentSessionChainResult>()
  return {
    promise,
    resolve: (result) => {
      if (done) {
        return
      }
      done = true
      onDoneListener?.()
      resolvePromise(result)
    },
    onDone: (listener) => {
      if (done) {
        listener()
      } else {
        onDoneListener = listener
      }
    }
  }
}

const sessionSendChains = new Map<string, Promise<StructuredAgentSessionChainResult>>()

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

/** Track a send in the session's FIFO send chain and return any predecessor tail to wait on. */
export function claimStructuredAgentSessionSendChain(
  sessionId: string,
  signal: StructuredAgentSessionChainSignal
): Promise<StructuredAgentSessionChainResult> | undefined {
  const predecessor = sessionSendChains.get(sessionId)
  let tailDone = false
  let predecessorDone = predecessor === undefined
  let ownDone = false
  let tail: Promise<StructuredAgentSessionChainResult>
  const clearIfTail = (): void => {
    if (!tailDone && predecessorDone && ownDone) {
      tailDone = true
      if (sessionSendChains.get(sessionId) === tail) {
        sessionSendChains.delete(sessionId)
      }
    }
  }
  tail = Promise.all([
    predecessor ?? Promise.resolve<StructuredAgentSessionChainResult>('continue'),
    signal.promise
  ]).then(([previous, own]): StructuredAgentSessionChainResult => {
    predecessorDone = true
    ownDone = true
    clearIfTail()
    return own === 'return-followers' || previous === 'return-followers'
      ? 'return-followers'
      : 'continue'
  })
  sessionSendChains.set(sessionId, tail)
  signal.onDone(() => {
    ownDone = true
    clearIfTail()
  })
  return predecessor
}

type ChainedSendReservation = {
  clientMessageId: string
  outcome: Promise<unknown>
  chain: StructuredAgentSessionChainSignal
  legacy: () => void
  active: () => boolean
  prepare: (
    input: Pick<StructuredAgentSessionSendInput, 'text' | 'attachments' | 'skills'>
  ) => boolean
  send: (target: RuntimeClientTarget) => unknown
  returnAfterLoss: () => void
}

type ChainedSendControls = {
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
    const predecessor = claimStructuredAgentSessionSendChain(input.sessionId, reservation.chain)
    void (predecessor ?? Promise.resolve<StructuredAgentSessionChainResult>('continue')).then(
      (previous) => {
        if (!reservation.active()) {
          return
        }
        if (previous === 'return-followers') {
          reservation.returnAfterLoss()
          return
        }
        reservation.send(input.target)
      }
    )
    return
  }

  const prepareAttachments = input.prepareAttachments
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
        const predecessor = claimStructuredAgentSessionSendChain(input.sessionId, reservation.chain)
        const previous = predecessor ? await predecessor : 'continue'
        if (!reservation.active()) {
          return
        }
        if (previous === 'return-followers') {
          reservation.returnAfterLoss()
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
      clearAttempt(reason)
    }
  })

  runAttempt()
}
