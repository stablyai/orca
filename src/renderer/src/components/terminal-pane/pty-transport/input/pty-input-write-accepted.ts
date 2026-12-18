import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import {
  isCoalesciblePtyInput,
  TERMINAL_INPUT_COALESCE_MAX_CODE_UNITS,
  type PendingPtyInputWrite,
  type PtyInputWriteQueueDeps
} from './pty-input-write-queue-contract'

export type AcceptedWriteRunner = {
  run: (work: () => Promise<boolean> | boolean) => Promise<boolean>
  writeBatch: (
    id: string,
    chunks: readonly string[],
    inputKind: TerminalInputKind
  ) => Promise<boolean>
  cancelAll: () => void
}

// Use per-write cancellation; queue-lifetime promise reactions retain every acknowledged write until teardown.
export function createAcceptedWriteRunner(
  deps: Pick<PtyInputWriteQueueDeps, 'writeAccepted' | 'writeAcceptedBatch'>
): AcceptedWriteRunner {
  const pendingCancels = new Set<() => void>()

  const run = async (work: () => Promise<boolean> | boolean): Promise<boolean> => {
    let cancel = (): void => undefined
    const cancelled = new Promise<boolean>((resolve) => {
      cancel = () => resolve(false)
    })
    // Install cancellation before writes because synchronous accepted callbacks may clear the queue reentrantly.
    pendingCancels.add(cancel)
    try {
      let result: Promise<boolean> | boolean
      try {
        result = work()
      } catch {
        return false
      }
      return await Promise.race([cancelled, Promise.resolve(result).catch(() => false)])
    } finally {
      pendingCancels.delete(cancel)
    }
  }

  const writeBatch = (
    id: string,
    chunks: readonly string[],
    inputKind: TerminalInputKind
  ): Promise<boolean> =>
    run(() => {
      if (deps.writeAcceptedBatch) {
        return deps.writeAcceptedBatch(id, chunks, inputKind)
      }
      return (async () => {
        for (const chunk of chunks) {
          if (!(await (deps.writeAccepted?.(id, chunk, inputKind) ?? false))) {
            return false
          }
        }
        return true
      })()
    })

  return {
    run,
    writeBatch,
    cancelAll: () => {
      for (const cancel of pendingCancels) {
        cancel()
      }
      pendingCancels.clear()
    }
  }
}

export function collectRemainingInputChunks(firstChunk: string, rest: Iterator<string>): string[] {
  const remaining = [firstChunk]
  for (let step = rest.next(); !step.done; step = rest.next()) {
    remaining.push(step.value)
  }
  return remaining
}

export function coalescePendingSmallWrites(
  first: PendingPtyInputWrite,
  firstPending: () => PendingPtyInputWrite | undefined,
  removePending: (item: PendingPtyInputWrite) => void
): string {
  let payload = first.text
  removePending(first)
  let peek: PendingPtyInputWrite | undefined
  while ((peek = firstPending())) {
    if (
      peek.id !== first.id ||
      peek.tooLarge !== false ||
      peek.chunks !== undefined ||
      !isCoalesciblePtyInput(peek) ||
      peek.inputKind !== first.inputKind ||
      payload.length + peek.text.length > TERMINAL_INPUT_COALESCE_MAX_CODE_UNITS
    ) {
      break
    }
    payload += peek.text
    removePending(peek)
  }
  return payload
}

export async function drainHeldMultiChunkItem(args: {
  readonly next: PendingPtyInputWrite
  readonly firstChunk: string
  readonly rest: Iterator<string>
  readonly deps: Pick<PtyInputWriteQueueDeps, 'write' | 'writeAcceptedBatch'>
  readonly removePending: (item: PendingPtyInputWrite, accepted?: boolean) => void
  readonly drainAcceptedBatch: (
    next: PendingPtyInputWrite,
    chunks: readonly string[]
  ) => Promise<'continue' | 'stop'>
  readonly yieldIfMorePending: () => Promise<void>
}): Promise<'handled' | 'stop' | 'fallback'> {
  const { next, firstChunk, rest, deps, removePending, drainAcceptedBatch, yieldIfMorePending } =
    args
  const remaining = collectRemainingInputChunks(firstChunk, rest)
  if (!next.resolveAccepted) {
    for (const part of remaining) {
      deps.write(next.id, part, next.inputKind)
    }
    removePending(next)
    await yieldIfMorePending()
    return 'handled'
  }
  if (!deps.writeAcceptedBatch) {
    return 'fallback'
  }
  return (await drainAcceptedBatch(next, remaining)) === 'stop' ? 'stop' : 'handled'
}
