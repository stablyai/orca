// Coda persists chat content in its SQLite store (~/.coda/coda.db). The chat view
// subscribes by polling the store read-only, inside the foreign SQLite reader
// worker, so WAL rebuilds and row decoding never block the main thread.

import { errorMessage } from '../../../../shared/errors/error-message'
import {
  DESKTOP_READ_WINDOW,
  UNFLUSHED_SETTLE_MS,
  type NativeChatTranscriptSubscription,
  type SubscribeNativeChatTranscriptArgs
} from '../../transcript-watching/transcript-watch-contract'
import { readCodaNativeChatTranscriptTail } from './transcript-coda'

const CODA_POLL_MS = 1_000

export function subscribeCodaNativeChatTranscript(
  args: SubscribeNativeChatTranscriptArgs,
  setupSignal?: AbortSignal
): NativeChatTranscriptSubscription {
  setupSignal?.throwIfAborted()
  const controller = new AbortController()
  const pollMs = args.resolvePollIntervalMs ?? CODA_POLL_MS
  const initialLimit =
    args.initialLimit && args.initialLimit > 0 ? args.initialLimit : DESKTOP_READ_WINDOW

  let closed = false
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let lastFingerprint: string | null = null
  let lastCount = 0
  let windowLimit = initialLimit
  let gateErrorEmitted = false
  let settled = false
  let settleTimer: ReturnType<typeof setTimeout> | null = null

  const onAbort = () => unsubscribe()
  setupSignal?.addEventListener('abort', onAbort, { once: true })

  function stopSettleTimer(): void {
    if (settleTimer) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
  }

  function settleUnflushed(): void {
    settleTimer = null
    if (closed || settled || !args.onTranscriptPending) {
      return
    }
    settled = true
    emitSafely(() => args.onTranscriptPending?.(), 'pending')
  }

  if (args.onTranscriptPending) {
    settleTimer = setTimeout(settleUnflushed, UNFLUSHED_SETTLE_MS)
    settleTimer.unref?.()
  }

  // Escaping subscriber errors would skip scheduling and permanently stop polling.
  function emitSafely(run: () => void, what: string): void {
    try {
      run()
    } catch (err) {
      console.warn(
        `Coda native-chat subscriber (${what}) threw; polling continues. ${errorMessage(err)}`
      )
    }
  }

  function scheduleTick(): void {
    if (closed) {
      return
    }
    pollTimer = setTimeout(() => {
      pollTimer = null
      void tick()
    }, pollMs)
    pollTimer.unref?.()
  }

  async function tick(): Promise<void> {
    if (closed) {
      return
    }
    try {
      const tail = await readCodaNativeChatTranscriptTail(
        { sessionId: args.sessionId, limit: windowLimit },
        controller.signal
      )
      if (closed) {
        return
      }
      if ('error' in tail) {
        if (!closed && lastFingerprint === null && !gateErrorEmitted && args.onInitialSnapshot) {
          gateErrorEmitted = true
          settled = true
          stopSettleTimer()
          const failure = tail.error
          emitSafely(() => args.onInitialSnapshot?.([], false, 0, failure), 'error')
        }
        scheduleTick()
        return
      }
      const fingerprint = `${tail.messages.length}:${tail.messages.at(-1)?.id ?? ''}`
      const firstSnapshot = lastFingerprint === null
      if (!firstSnapshot && fingerprint === lastFingerprint) {
        scheduleTick()
        return
      }
      if (firstSnapshot) {
        lastFingerprint = fingerprint
        lastCount = tail.messages.length
        settled = true
        stopSettleTimer()
        emitSafely(
          () => args.onInitialSnapshot?.(tail.messages, tail.hasMore, tail.beforeOffset),
          'snapshot'
        )
        scheduleTick()
        return
      }
      if (tail.messages.length < lastCount) {
        // Shrink or rewrite: republish the whole window.
        emitSafely(
          () => args.onReplace?.(tail.messages, tail.hasMore, tail.beforeOffset),
          'replace'
        )
      } else if (tail.messages.length > lastCount) {
        const appended = tail.messages.slice(lastCount)
        emitSafely(() => args.onAppend(appended), 'append')
      } else {
        emitSafely(() => args.onUpdate?.(tail.messages), 'update')
      }
      lastFingerprint = fingerprint
      lastCount = tail.messages.length
      scheduleTick()
    } catch (err) {
      if (!closed && lastFingerprint === null && !gateErrorEmitted && args.onInitialSnapshot) {
        gateErrorEmitted = true
        settled = true
        stopSettleTimer()
        const failure = errorMessage(err)
        emitSafely(() => args.onInitialSnapshot?.([], false, 0, failure), 'error')
      }
      scheduleTick()
    }
  }

  function unsubscribe(): void {
    if (closed) {
      return
    }
    closed = true
    controller.abort()
    setupSignal?.removeEventListener('abort', onAbort)
    stopSettleTimer()
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  void tick()
  return { unsubscribe, watching: true }
}
