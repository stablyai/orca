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
  // id -> content hash of every published row, so same-count rewrites are detected per row.
  const publishedFingerprints = new Map<string, string>()
  // Insertion order of published ids, so a window slide (oldest dropped) is distinguishable
  // from a mid-window deletion.
  const publishedIdOrder: string[] = []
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
      const missing = publishedIdOrder.filter((id) => !presentIds.has(id))
      // Appends are id-based: a fixed-size window keeps its count while sliding, so a
      // count comparison would miss rows that pushed older ones out of the window.
      const appended = tail.messages.filter((message) => !publishedFingerprints.has(message.id))
      const appendedIds = new Set(appended.map((message) => message.id))
      // Only already-published rows whose content changed are in-place updates; new rows
      // are appends even though they are also absent from the fingerprint map.
      const rewritten = tail.messages.filter(
        (message) =>
          !appendedIds.has(message.id) &&
          publishedFingerprints.get(message.id) !== rowFingerprint(message)
      )
      const missingSet = new Set(missing)
      const droppedAreOldest =
        missing.length > 0 &&
        publishedIdOrder.slice(0, missing.length).every((id) => missingSet.has(id))
      const firstFreshIndex = tail.messages.findIndex((message) => appendedIds.has(message.id))
      const freshAreSuffix =
        firstFreshIndex === -1 ||
        tail.messages.slice(firstFreshIndex).every((message) => appendedIds.has(message.id))
      // A slide drops the oldest rows only when fresh rows push them out; a drop with no
      // fresh rows is a deletion (or a shrink) and must republish.
      const isSlide = droppedAreOldest && freshAreSuffix && appended.length > 0
      if (missing.length > 0 && !isSlide) {
        // Mid-window deletion, shrink, or reshuffle: republish the whole window.
        emitSafely(
          () => args.onReplace?.(tail.messages, tail.hasMore, tail.beforeOffset),
          'replace'
        )
        // The replaced window is the new baseline: stale ids must not turn the next
        // append into another replace.
        publishedFingerprints.clear()
        publishedIdOrder.length = 0
      } else if (appended.length > 0) {
        // New rows (including a slid window): in-place rewrites ride along as updates.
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
        publishedFingerprints.clear()
        publishedIdOrder.length = 0
      }
      rememberPublished(tail.messages)
      lastFingerprint = fingerprint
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
      if (!publishedFingerprints.has(message.id)) {
        publishedIdOrder.push(message.id)
      }
      publishedFingerprints.set(message.id, rowFingerprint(message))
    }
    // Keep the map bounded to the newest window.
    while (publishedFingerprints.size > DESKTOP_READ_WINDOW * 2) {
      const oldest = publishedIdOrder.shift()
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
