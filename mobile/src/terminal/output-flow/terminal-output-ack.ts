import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type {
  TerminalWebViewHandle,
  TerminalWriteParseStatus
} from '../webview/terminal-webview-contract'
import type { TerminalWebViewCommand } from '../webview/terminal-webview-messages'
import { createTerminalWriteCoalescer } from './terminal-write-coalescer'

// Ack in batches: per-chunk acks would double the phone's request rate during a flood.
const ACK_BATCH_UNITS = 128 * 1024
// A tail under the batch still needs credit back, or a later large chunk waits on it forever.
// Measured from the first unacked unit, so a steady trickle can't postpone it and typing echoes share one ack.
const ACK_DELAY_MS = 250

export type TerminalOutputAck = {
  /** The `terminal.subscribe` capabilities, with `outputAck` when this terminal can ack. */
  capabilities: Record<string, 1>
  /** Reads the host's `subscribed` reply; a replayed subscribe brings a new token and forgets the old stream's debt. */
  start: (subscribed: Record<string, unknown>) => void
  /** For a credited stream's Output event: the callback to run once xterm has parsed it, or once it is dropped unwritten. */
  owe: (event: Record<string, unknown>) => (() => void) | null
}

/** Returns parsed Output units (UTF-16, as received) to the host's per-stream credit window. */
export function createTerminalOutputAck(args: {
  client: Pick<RpcClient, 'sendRequest'>
  capabilities: Record<string, 1>
  // Only a terminal that reports what xterm parsed may ask; otherwise its stream would stall.
  terminal: TerminalWebViewHandle | undefined
  isCurrent: () => boolean
}): TerminalOutputAck {
  const asks = args.terminal?.writeWithParseAck !== undefined
  let streamToken: string | null = null
  let parsedUnits = 0
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  const cancelFlushTimer = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
  }

  const armFlush = () => {
    if (flushTimer === null) {
      flushTimer = setTimeout(flush, ACK_DELAY_MS)
    }
  }

  function flush() {
    cancelFlushTimer()
    if (streamToken !== null && parsedUnits > 0 && args.isCurrent()) {
      const params = { streamToken, units: parsedUnits }
      void args.client.sendRequest('terminal.ackOutput', params).catch((error: unknown) => {
        // Retry a refused send (bridge request cap) on the timer, never inline: an inline refusal would spin in microtasks.
        if (!isRpcDeliveryUnknown(error) && params.streamToken === streamToken) {
          parsedUnits += params.units
          armFlush()
        }
      })
    }
    parsedUnits = 0
  }

  return {
    capabilities: asks ? { ...args.capabilities, outputAck: 1, replayEnd: 1 } : args.capabilities,
    start(subscribed) {
      cancelFlushTimer()
      parsedUnits = 0
      // Credit only after the echo: a host that didn't echo refuses `terminal.ackOutput`.
      streamToken =
        asks && subscribed.outputAck === true && typeof subscribed.streamToken === 'string'
          ? subscribed.streamToken
          : null
    },
    owe(event) {
      const units = typeof event.chunk === 'string' ? event.chunk.length : 0
      if (streamToken === null || event.type !== 'data' || units === 0) {
        return null
      }
      // Tokens are unique per subscribe, so a replayed stream's token ignores the old stream's settles.
      const owedToken = streamToken
      return () => {
        if (owedToken !== streamToken) {
          return
        }
        parsedUnits += units
        if (parsedUnits >= ACK_BATCH_UNITS) {
          flush()
        } else {
          armFlush()
        }
      }
    }
  }
}

/** Writes one Output event; output that can't be written is settled at once so its credit is not lost. */
export function writeTerminalStreamOutput(args: {
  handle: string
  chunk: string
  terminal: TerminalWebViewHandle | undefined
  initialized: boolean
  settle: (() => void) | null
  onParseSettled?: (status: TerminalWriteParseStatus, generation: number) => void
}): void {
  const { handle, chunk, terminal, settle, onParseSettled } = args
  // Missing refs explain input-working/blank-output states after unmount or missing scrollback.
  if (!terminal) {
    console.log('[fit][session] data DROPPED — no terminal ref', {
      handle: handle.slice(-8),
      chunkLen: chunk.length,
      initialized: args.initialized
    })
    settle?.()
    onParseSettled?.('aborted', 0)
    return
  }
  if (!args.initialized) {
    console.log('[fit][session] data RECEIVED before scrollback', {
      handle: handle.slice(-8),
      chunkLen: chunk.length
    })
  }
  if ((settle || onParseSettled) && terminal.writeWithParseAck) {
    terminal.writeWithParseAck(chunk, (status = 'committed', generation = 0) => {
      settle?.()
      onParseSettled?.(status, generation)
    })
    return
  }
  terminal.write(chunk)
  settle?.()
  onParseSettled?.('committed', terminal.currentGeneration?.() ?? 0)
}

type PendingParseSettle = (status: TerminalWriteParseStatus, ackGeneration?: number) => void

/** The controller's write path. In-process documents keep `onParsed` callbacks directly; native WebViews
 *  batch writes through the coalescer and report parse completion back via `ackId`, enabling flow control
 *  and incremental stream resume on iOS/Android too. `clear`/`abortPending` settle flow-control credit with
 *  `'aborted'` without falsely reporting to recovery/replay that discarded writes committed in the document. */
export function createTerminalDocumentWrites(
  post: (command: TerminalWebViewCommand) => void,
  { coalesce, getGeneration }: { coalesce?: boolean; getGeneration?: () => number }
) {
  const unparsed = new Set<PendingParseSettle>()
  let nextAckId = 0
  let batchSettles: PendingParseSettle[] = []
  const pendingByAckId = new Map<number, PendingParseSettle[]>()
  const readGeneration = () => getGeneration?.() ?? 0
  const coalescer = createTerminalWriteCoalescer(
    (data) => {
      const generation = readGeneration()
      if (batchSettles.length === 0) {
        post({ type: 'write', data, generation })
        return
      }
      const ackId = ++nextAckId
      pendingByAckId.set(ackId, batchSettles)
      batchSettles = []
      post({ type: 'write', data, ackId, generation })
    },
    { coalesce }
  )
  const makeSettle = (
    onParsed: (status: TerminalWriteParseStatus, generation: number) => void
  ): { settle: PendingParseSettle; writeGeneration: number } => {
    const writeGeneration = readGeneration()
    const settle: PendingParseSettle = (status, ackGeneration) => {
      if (!unparsed.delete(settle)) {
        return
      }
      const matchesGeneration =
        (ackGeneration === undefined || ackGeneration === writeGeneration) &&
        (getGeneration === undefined || getGeneration() === writeGeneration)
      onParsed(
        status === 'committed' && matchesGeneration ? 'committed' : 'aborted',
        writeGeneration
      )
    }
    unparsed.add(settle)
    return { settle, writeGeneration }
  }
  const writeWithParseAck = (
    data: string,
    onParsed: (status?: TerminalWriteParseStatus, generation?: number) => void
  ) => {
    const { settle, writeGeneration } = makeSettle(onParsed)
    if (coalesce === false) {
      post({
        type: 'write',
        data,
        generation: writeGeneration,
        onParsed: () => settle('committed', writeGeneration)
      })
      return
    }
    if (data === '') {
      // Fence behind earlier buffered or in-flight writes rather than settling ahead of them.
      coalescer.flushNow()
      const ackId = ++nextAckId
      pendingByAckId.set(ackId, [settle])
      post({ type: 'write', data: '', ackId, generation: writeGeneration })
      return
    }
    batchSettles.push(settle)
    coalescer.write(data)
  }
  const flushWriteFence = (
    onSettled: (status: TerminalWriteParseStatus, generation: number) => void
  ) => {
    coalescer.flushNow()
    const { settle, writeGeneration } = makeSettle(onSettled)
    if (coalesce === false) {
      post({
        type: 'write',
        data: '',
        generation: writeGeneration,
        onParsed: () => settle('committed', writeGeneration)
      })
      return
    }
    const ackId = ++nextAckId
    pendingByAckId.set(ackId, [settle])
    post({ type: 'write', data: '', ackId, generation: writeGeneration })
  }
  const settleAckBucket = (
    ackId: number,
    status: TerminalWriteParseStatus,
    ackGeneration?: number
  ) => {
    const settles = pendingByAckId.get(ackId)
    if (!settles) {
      return
    }
    pendingByAckId.delete(ackId)
    for (let index = 0; index < settles.length; index += 1) {
      settles[index]!(status, ackGeneration)
    }
  }
  const ackParsed = (ackId: number, ackGeneration?: number) => {
    settleAckBucket(ackId, 'committed', ackGeneration)
  }
  const abortPending = (ackId: number) => {
    settleAckBucket(ackId, 'aborted')
  }
  return {
    ...coalescer,
    ackParsed,
    abortPending,
    flushWriteFence,
    clear() {
      coalescer.clear()
      batchSettles = []
      pendingByAckId.clear()
      for (const settle of Array.from(unparsed)) {
        settle('aborted')
      }
    },
    parseAck: { writeWithParseAck, flushWriteFence }
  }
}
