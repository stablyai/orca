// Coda persists chat content in its SQLite store (~/.coda/coda.db). The chat view
// subscribes by polling the store read-only, inside the foreign SQLite reader
// worker, so WAL rebuilds and row decoding never block the main thread.

import { createHash } from 'node:crypto'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  DESKTOP_READ_WINDOW,
  UNFLUSHED_SETTLE_MS,
  type NativeChatTranscriptSubscription,
  type SubscribeNativeChatTranscriptArgs
} from '../../transcript-watching/transcript-watch-contract'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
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
  // id -> content hash of every published row, so same-count rewrites are detected per row.
  const publishedFingerprints = new Map<string, string>()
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
      // Content-aware: a same-count rewrite of the newest row must not look unchanged.
      const fingerprint = tail.messages
        .map((message) => `${message.id}:${rowFingerprint(message)}`)
        .join('|')
      const firstSnapshot = lastFingerprint === null
      if (!firstSnapshot && fingerprint === lastFingerprint) {
        scheduleTick()
        return
      }
      if (firstSnapshot) {
        rememberPublished(tail.messages)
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
      const presentIds = new Set(tail.messages.map((message) => message.id))
      const removed = [...publishedFingerprints.keys()].some((id) => !presentIds.has(id))
      const appended = tail.messages.slice(lastCount)
      const appendedIds = new Set(appended.map((message) => message.id))
      // Only already-published rows whose content changed are in-place updates; new rows
      // are appends even though they are also absent from the fingerprint map.
      const rewritten = tail.messages.filter(
        (message) =>
          !appendedIds.has(message.id) &&
          publishedFingerprints.get(message.id) !== rowFingerprint(message)
      )
      if (tail.messages.length < lastCount || removed) {
        // Shrink, deletion, or rewrite: republish the whole window.
        emitSafely(
          () => args.onReplace?.(tail.messages, tail.hasMore, tail.beforeOffset),
          'replace'
        )
      } else if (tail.messages.length > lastCount) {
        // New rows: in-place rewrites inside the window ride along as updates.
        if (rewritten.length > 0) {
          emitSafely(() => args.onUpdate?.(rewritten), 'update')
        }
        emitSafely(() => args.onAppend(appended), 'append')
      } else if (rewritten.length > 0 && args.onUpdate) {
        emitSafely(() => args.onUpdate?.(rewritten), 'update')
      } else if (rewritten.length > 0) {
        emitSafely(
          () => args.onReplace?.(tail.messages, tail.hasMore, tail.beforeOffset),
          'replace'
        )
      }
      rememberPublished(tail.messages)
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

  /** Per-row content fingerprint: same id with different bytes is an in-place rewrite. */
  function rowFingerprint(message: NativeChatMessage): string {
    return createHash('sha256')
      .update(JSON.stringify(message.blocks) ?? '')
      .digest('hex')
  }

  function rememberPublished(messages: readonly NativeChatMessage[]): void {
    for (const message of messages) {
      publishedFingerprints.set(message.id, rowFingerprint(message))
    }
    // Keep the map bounded to the newest window.
    while (publishedFingerprints.size > DESKTOP_READ_WINDOW * 2) {
      const oldest = publishedFingerprints.keys().next().value
      if (oldest === undefined) {
        break
      }
      publishedFingerprints.delete(oldest)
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
