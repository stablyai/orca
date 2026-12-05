import { yieldToEventLoop } from '../../../../../../shared/concurrency/event-loop-yield'
import {
  isTerminalInputTooLargeWithDeferredMeasurement,
  iterateTerminalInputChunks
} from '../../../../../../shared/terminal/input/terminal-input'
import {
  isCoalesciblePtyInput,
  PTY_INPUT_WRITE_QUEUE_MAX_PENDING_REPLIES,
  PTY_INPUT_WRITE_QUEUE_MAX_PENDING_REPLY_CODE_UNITS,
  TERMINAL_INPUT_COALESCE_MAX_CODE_UNITS,
  type PendingPtyInputWrite,
  type PtyInputWriteQueue,
  type PtyInputWriteQueueDeps
} from './pty-input-write-queue-contract'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import {
  createHeadQueue,
  peekHeadQueue,
  resetHeadQueue,
  shiftHeadQueue
} from './pty-input-write-head-queue'

export function createPtyInputWriteQueue(deps: PtyInputWriteQueueDeps): PtyInputWriteQueue {
  const yieldBetweenWrites = deps.yieldBetweenWrites ?? yieldToEventLoop
  const pendingOrdinary = createHeadQueue()
  const pendingReplies = createHeadQueue()
  let pendingReplyCount = 0
  let pendingReplyCodeUnits = 0
  let nextSequence = 0
  let generation = 0
  let failedGeneration: number | null = null
  let drainPromise: Promise<void> | null = null
  const pendingAcceptedCancels = new Set<() => void>()

  function resetSequenceIfEmpty(): void {
    if (pendingOrdinary.items.length === 0 && pendingReplies.items.length === 0) {
      nextSequence = 0
    }
  }

  function firstPending(): PendingPtyInputWrite | undefined {
    const ordinary = peekHeadQueue(pendingOrdinary)
    const reply = peekHeadQueue(pendingReplies)
    if (!ordinary) {
      return reply
    }
    if (!reply) {
      return ordinary
    }
    return ordinary.sequence < reply.sequence ? ordinary : reply
  }

  function shiftOrdinary(): PendingPtyInputWrite | undefined {
    const removed = shiftHeadQueue(pendingOrdinary)
    resetSequenceIfEmpty()
    return removed
  }

  function shiftReply(): PendingPtyInputWrite | undefined {
    const removed = shiftHeadQueue(pendingReplies)
    if (removed) {
      pendingReplyCount -= 1
      pendingReplyCodeUnits -= removed.text.length
    }
    resetSequenceIfEmpty()
    return removed
  }

  function removePending(item: PendingPtyInputWrite, accepted?: boolean): void {
    if (item.replyOnly) {
      shiftReply()
    } else {
      shiftOrdinary()
    }
    if (accepted !== undefined) {
      item.resolveAccepted?.(accepted)
    }
  }

  function admitReply(text: string): boolean {
    if (text.length > PTY_INPUT_WRITE_QUEUE_MAX_PENDING_REPLY_CODE_UNITS) {
      return false
    }
    while (
      pendingReplyCount >= PTY_INPUT_WRITE_QUEUE_MAX_PENDING_REPLIES ||
      pendingReplyCodeUnits + text.length > PTY_INPUT_WRITE_QUEUE_MAX_PENDING_REPLY_CODE_UNITS
    ) {
      if (!shiftReply()) {
        return false
      }
    }
    return true
  }

  function clearPending(): void {
    for (let index = pendingOrdinary.head; index < pendingOrdinary.items.length; index += 1) {
      pendingOrdinary.items[index]?.resolveAccepted?.(false)
    }
    resetHeadQueue(pendingOrdinary)
    resetHeadQueue(pendingReplies)
    pendingReplyCount = 0
    pendingReplyCodeUnits = 0
    nextSequence = 0
  }

  // Use per-write cancellation; queue-lifetime promise reactions retain every acknowledged write until teardown.
  async function writeAcceptedChunk(item: PendingPtyInputWrite, data: string): Promise<boolean> {
    let cancel = (): void => undefined
    const cancelled = new Promise<boolean>((resolve) => {
      cancel = () => resolve(false)
    })
    // Install cancellation before writes because synchronous accepted callbacks may clear the queue reentrantly.
    pendingAcceptedCancels.add(cancel)
    try {
      return await Promise.race([
        cancelled,
        Promise.resolve(
          deps.writeAccepted?.(item.id, data, item.inputKind, item.captureSequence) ?? false
        ).catch(() => false)
      ])
    } finally {
      pendingAcceptedCancels.delete(cancel)
    }
  }

  async function drain(): Promise<void> {
    let failureGeneration = generation
    // Why: the drain yields, so the owner may rebind before the failure surfaces; report the id that actually failed.
    let failingId: string | null = null
    try {
      let next: PendingPtyInputWrite | undefined
      while ((next = firstPending())) {
        failureGeneration = generation
        failingId = next.id
        if (!deps.isWritable(next.id)) {
          removePending(next, false)
          continue
        }
        if (next.tooLarge !== false) {
          next.tooLarge = await Promise.resolve(next.tooLarge).catch(() => true)
          if (firstPending() !== next) {
            continue
          }
          if (next.tooLarge) {
            removePending(next, false)
            continue
          }
          if (!deps.isWritable(next.id)) {
            removePending(next, false)
            continue
          }
        }
        // Coalesce validated small entries without changing bytes; per-item nested timers throttle dense wheel/repeat input to ≥4ms and replay gestures seconds late.
        if (next.chunks === undefined && isCoalesciblePtyInput(next)) {
          let payload = next.text
          const captureSequence = next.captureSequence
          removePending(next)
          let peek: PendingPtyInputWrite | undefined
          while ((peek = firstPending())) {
            if (
              peek.id !== next.id ||
              peek.tooLarge !== false ||
              peek.chunks !== undefined ||
              !isCoalesciblePtyInput(peek) ||
              peek.inputKind !== next.inputKind ||
              peek.captureSequence !== captureSequence ||
              payload.length + peek.text.length > TERMINAL_INPUT_COALESCE_MAX_CODE_UNITS
            ) {
              break
            }
            payload += peek.text
            removePending(peek)
          }
          deps.write(next.id, payload, next.inputKind, captureSequence)
          if (firstPending()) {
            await yieldBetweenWrites()
          }
          continue
        }
        next.chunks ??= iterateTerminalInputChunks(next.text)
        const chunk =
          next.nextChunk === undefined ? next.chunks.next() : { done: false, value: next.nextChunk }
        next.nextChunk = undefined
        if (chunk.done) {
          removePending(next, true)
          continue
        }
        const writeGeneration = generation
        const accepted = next.resolveAccepted
          ? await writeAcceptedChunk(next, chunk.value)
          : (deps.write(next.id, chunk.value, next.inputKind, next.captureSequence), true)
        if (generation !== writeGeneration || firstPending() !== next) {
          continue
        }
        if (!accepted) {
          clearPending()
          return
        }
        const following = next.chunks.next()
        if (following.done) {
          removePending(next, true)
        } else {
          next.nextChunk = following.value
        }
        if (firstPending()) {
          await yieldBetweenWrites()
        }
      }
    } catch (error) {
      const failureIsCurrent = generation === failureGeneration
      if (failureIsCurrent) {
        clearPending()
        failedGeneration = generation
      }
      console.warn('[pty-input-write-queue] drain failed:', error)
      if (failureIsCurrent && failingId !== null) {
        try {
          deps.onDrainFailure?.(failingId)
        } catch (recoveryError) {
          console.warn('[pty-input-write-queue] failure handler failed:', recoveryError)
        }
      }
    }
  }

  function scheduleDrain(): void {
    if (drainPromise) {
      return
    }
    const finishDrain = (): void => {
      drainPromise = null
      if (firstPending()) {
        scheduleDrain()
      }
    }
    // Reserve the worker before drain() can invoke a reentrant write callback.
    drainPromise = Promise.resolve()
    drainPromise = drain().finally(finishDrain)
  }

  function enqueueInput(
    id: string,
    text: string,
    queryReply: boolean,
    inputKind: TerminalInputKind,
    resolveAccepted?: PendingPtyInputWrite['resolveAccepted'],
    captureSequence?: number
  ): boolean {
    try {
      if (failedGeneration === generation) {
        resolveAccepted?.(false)
        return false
      }
      // Every query reply stays atomic so host-side ordering can classify it (#13892).
      const replyOnly = queryReply
      if (replyOnly && !admitReply(text)) {
        return false
      }
      const tooLarge = replyOnly ? false : isTerminalInputTooLargeWithDeferredMeasurement(text)
      if (tooLarge === true) {
        resolveAccepted?.(false)
        return false
      }
      const item = {
        sequence: nextSequence,
        captureSequence,
        id,
        text,
        replyOnly,
        inputKind,
        tooLarge,
        resolveAccepted
      }
      nextSequence += 1
      if (replyOnly) {
        pendingReplies.items.push(item)
        pendingReplyCount += 1
        pendingReplyCodeUnits += text.length
      } else {
        pendingOrdinary.items.push(item)
      }
      scheduleDrain()
      return true
    } catch {
      resolveAccepted?.(false)
      return false
    }
  }

  return {
    enqueue: (id, data, inputKind, captureSequence) =>
      enqueueInput(id, data, false, inputKind, undefined, captureSequence),

    enqueueQueryReply(id: string, data: string): boolean {
      return enqueueInput(id, data, true, 'query-reply')
    },

    enqueueAccepted: (id, data, inputKind, captureSequence) =>
      new Promise((resolve) => {
        enqueueInput(id, data, false, inputKind, resolve, captureSequence)
      }),

    async waitForDrain(): Promise<void> {
      while (drainPromise) {
        await drainPromise
      }
    },

    clear(): void {
      generation += 1
      failedGeneration = null
      clearPending()
      for (const cancel of pendingAcceptedCancels) {
        cancel()
      }
      pendingAcceptedCancels.clear()
    }
  }
}
