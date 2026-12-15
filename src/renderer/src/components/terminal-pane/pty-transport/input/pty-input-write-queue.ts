import { yieldToEventLoop } from '../../../../../../shared/concurrency/event-loop-yield'
import { isXtermMouseReport } from '../../input/pointer/terminal-pointer-input-sequences'
import {
  isTerminalInputTooLargeWithDeferredMeasurement,
  iterateTerminalInputChunks
} from '../../../../../../shared/terminal/input/terminal-input'
import {
  isCoalesciblePtyInput,
  type PendingPtyInputWrite,
  type PtyInputWriteQueue,
  type PtyInputWriteQueueDeps
} from './pty-input-write-queue-contract'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import {
  coalescePendingSmallWrites,
  createAcceptedWriteRunner,
  drainHeldMultiChunkItem
} from './pty-input-write-accepted'
import { createPendingPtyWriteStore } from './pty-input-write-head-queue'

export function createPtyInputWriteQueue(deps: PtyInputWriteQueueDeps): PtyInputWriteQueue {
  const yieldBetweenWrites = deps.yieldBetweenWrites ?? yieldToEventLoop
  const pending = createPendingPtyWriteStore()
  const firstPending = (): PendingPtyInputWrite | undefined => pending.first()
  const removePending = (item: PendingPtyInputWrite, accepted?: boolean): void =>
    pending.remove(item, accepted)
  const clearPending = (): void => pending.clear()
  let generation = 0
  let failedGeneration: number | null = null
  let drainPromise: Promise<void> | null = null
  let microtaskDrainScheduled = false
  const acceptedRunner = createAcceptedWriteRunner(deps)

  async function yieldIfMorePending(): Promise<void> {
    if (firstPending()) {
      await yieldBetweenWrites()
    }
  }

  async function drainAcceptedBatch(
    next: PendingPtyInputWrite,
    chunks: readonly string[]
  ): Promise<'continue' | 'stop'> {
    const writeGeneration = generation
    const accepted = await acceptedRunner.writeBatch(next.id, chunks, next.inputKind)
    if (generation !== writeGeneration || firstPending() !== next) {
      return 'continue'
    }
    if (!accepted) {
      clearPending()
      return 'stop'
    }
    removePending(next, true)
    await yieldIfMorePending()
    return 'continue'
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
          if (next.tooLarge || !deps.isWritable(next.id)) {
            removePending(next, false)
            continue
          }
        }
        // Coalesce validated small entries without changing bytes; per-item nested timers throttle dense wheel/repeat input to ≥4ms and replay gestures seconds late.
        if (next.chunks === undefined && isCoalesciblePtyInput(next)) {
          deps.write(
            next.id,
            coalescePendingSmallWrites(next, firstPending, removePending),
            next.inputKind
          )
          await yieldIfMorePending()
          continue
        }
        if (next.batchChunks !== undefined) {
          if ((await drainAcceptedBatch(next, next.batchChunks)) === 'stop') {
            return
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
        if (deps.isHeldForOwnershipRelease?.(next.id)) {
          // Keep multi-chunk items atomic in the hold buffer so detach cannot split a bracketed paste.
          const heldStatus = await drainHeldMultiChunkItem({
            next,
            firstChunk: chunk.value,
            rest: next.chunks,
            deps,
            removePending,
            drainAcceptedBatch,
            yieldIfMorePending
          })
          if (heldStatus === 'stop') {
            return
          }
          if (heldStatus === 'handled') {
            continue
          }
        }
        const writeGeneration = generation
        const { id, inputKind } = next
        const accepted = next.resolveAccepted
          ? await acceptedRunner.run(() =>
              deps.writeAccepted ? deps.writeAccepted(id, chunk.value, inputKind) : false
            )
          : (deps.write(id, chunk.value, inputKind), true)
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

  function scheduleMicrotaskDrain(): void {
    if (drainPromise || microtaskDrainScheduled) {
      return
    }
    microtaskDrainScheduled = true
    queueMicrotask(() => {
      microtaskDrainScheduled = false
      if (firstPending()) {
        scheduleDrain()
      }
    })
  }

  function enqueueInput(
    id: string,
    text: string,
    queryReply: boolean,
    inputKind: TerminalInputKind,
    resolveAccepted?: PendingPtyInputWrite['resolveAccepted']
  ): boolean {
    try {
      if (failedGeneration === generation) {
        resolveAccepted?.(false)
        return false
      }
      // Every query reply stays atomic so host-side ordering can classify it (#13892).
      const replyOnly = queryReply
      if (replyOnly && !pending.admitReply(text)) {
        return false
      }
      const tooLarge = queryReply ? false : isTerminalInputTooLargeWithDeferredMeasurement(text)
      if (tooLarge === true) {
        resolveAccepted?.(false)
        return false
      }
      pending.push({ id, text, replyOnly, inputKind, tooLarge, resolveAccepted })
      if (!replyOnly && !resolveAccepted && isXtermMouseReport(text)) {
        scheduleMicrotaskDrain()
      } else {
        scheduleDrain()
      }
      return true
    } catch {
      resolveAccepted?.(false)
      return false
    }
  }

  return {
    enqueue: (id, data, inputKind) => enqueueInput(id, data, false, inputKind),
    enqueueQueryReply: (id, data) => enqueueInput(id, data, true, 'query-reply'),
    enqueueAccepted: (id, data, inputKind) =>
      new Promise((resolve) => {
        enqueueInput(id, data, false, inputKind, resolve)
      }),

    enqueueBatchAccepted: (id, chunks, inputKind) =>
      new Promise((resolve) => {
        if (failedGeneration === generation) {
          resolve(false)
          return
        }
        if (chunks.length === 0) {
          resolve(true)
          return
        }
        pending.push({
          id,
          text: '',
          batchChunks: chunks,
          replyOnly: false,
          inputKind,
          tooLarge: false,
          resolveAccepted: resolve
        })
        scheduleDrain()
      }),

    async waitForDrain(): Promise<void> {
      while (microtaskDrainScheduled || drainPromise) {
        if (microtaskDrainScheduled && !drainPromise) {
          await new Promise<void>((resolve) => queueMicrotask(resolve))
          continue
        }
        await drainPromise
      }
    },

    clear(): void {
      generation += 1
      failedGeneration = null
      microtaskDrainScheduled = false
      clearPending()
      acceptedRunner.cancelAll()
    }
  }
}
