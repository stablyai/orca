// Host-wide 16 MiB byte budget and clearable bounded I/O helpers for BotToolRelay `tools/list`.
import { once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { OversizedMcpFrameSample } from '#shared/mcp-servers/node-mcp-frame-sample'

export const MAX_NORMALIZED_BODY_BYTES = 2 * 1024 * 1024
export const MAX_HOST_NORMALIZE_BYTES = 16 * 1024 * 1024
/** Worst-case JSON expansion (`{"type":"array"}` -> +26 B) is 2.625x; reserve 3x, then shrink to output. */
export const OUTPUT_EXPANSION_FACTOR = 3
export const INITIAL_CHUNKED_RESERVE_BYTES = 256 * 1024
const NORMALIZE_IO_DEADLINE_MS = 15_000

type BudgetWaiter = { bytes: number; resolve: () => void }
let hostReservedBytes = 0
const budgetWaiters: BudgetWaiter[] = []

function wakeBudgetWaiters(): void {
  while (
    budgetWaiters.length > 0 &&
    hostReservedBytes + budgetWaiters[0]!.bytes <= MAX_HOST_NORMALIZE_BYTES
  ) {
    const head = budgetWaiters.shift()!
    hostReservedBytes += head.bytes
    head.resolve()
  }
}

export function createNormalizeByteBudget() {
  let held = 0
  const adjust = (target: number): boolean => {
    const delta = target - held
    if (delta > 0) {
      if (hostReservedBytes + delta > MAX_HOST_NORMALIZE_BYTES) {
        return false
      }
      hostReservedBytes += delta
      held = target
    } else if (delta < 0) {
      hostReservedBytes = Math.max(0, hostReservedBytes + delta)
      held = target
      wakeBudgetWaiters()
    }
    return true
  }
  return {
    get held(): number {
      return held
    },
    async reserveInitial(bytes: number, signal: AbortSignal): Promise<boolean> {
      if (bytes <= 0 || held > 0) {
        return true
      }
      if (bytes > MAX_HOST_NORMALIZE_BYTES) {
        return false
      }
      signal.throwIfAborted()
      if (budgetWaiters.length === 0 && hostReservedBytes + bytes <= MAX_HOST_NORMALIZE_BYTES) {
        hostReservedBytes += bytes
        held += bytes
        return true
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          const idx = budgetWaiters.indexOf(waiter)
          if (idx !== -1) {
            budgetWaiters.splice(idx, 1)
            wakeBudgetWaiters()
          }
          reject(signal.reason)
        }
        const waiter: BudgetWaiter = {
          bytes,
          resolve: () => {
            signal.removeEventListener('abort', onAbort)
            held += bytes
            resolve()
          }
        }
        budgetWaiters.push(waiter)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      return true
    },
    tryGrowForInput: (inputTotal: number): boolean =>
      inputTotal <= MAX_NORMALIZED_BODY_BYTES &&
      (inputTotal * OUTPUT_EXPANSION_FACTOR <= held ||
        adjust(inputTotal * OUTPUT_EXPANSION_FACTOR)),
    settleToOutput: (outputBytes: number): boolean => adjust(outputBytes),
    release: (): void => {
      adjust(0)
    }
  }
}

/** Runs `run` with a clearable per-step deadline (never leaves dangling timers behind). */
export async function withIoDeadline<T>(
  signal: AbortSignal,
  run: (stepSignal: AbortSignal) => Promise<T>
): Promise<T> {
  signal.throwIfAborted()
  const step = new AbortController()
  const onParentAbort = (): void => step.abort(signal.reason)
  signal.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(
    () => step.abort(new Error('normalize io deadline')),
    NORMALIZE_IO_DEADLINE_MS
  )
  timer.unref?.()
  try {
    return await run(step.signal)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onParentAbort)
  }
}

export async function readNextChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  bounded: boolean
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!bounded) {
    return await reader.read()
  }
  return await withIoDeadline(signal, (stepSignal) => {
    stepSignal.throwIfAborted()
    return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      const onAbort = (): void => reject(stepSignal.reason)
      stepSignal.addEventListener('abort', onAbort, { once: true })
      reader.read().then(
        (result) => {
          stepSignal.removeEventListener('abort', onAbort)
          resolve(result)
        },
        (error: unknown) => {
          stepSignal.removeEventListener('abort', onAbort)
          reject(error)
        }
      )
    })
  })
}

export async function writeChunk(
  res: ServerResponse,
  chunk: Buffer | Uint8Array,
  signal: AbortSignal,
  bounded = false
): Promise<void> {
  if (res.write(chunk)) {
    return
  }
  await (bounded
    ? withIoDeadline(signal, (stepSignal) => once(res, 'drain', { signal: stepSignal }))
    : once(res, 'drain', { signal }))
}

function sampledSseData(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5))
    .join('\n')
}

export class OversizedSseSample extends OversizedMcpFrameSample {
  // Save the line's "data:" prefix plus room for a UTF-8 BOM as it leaves the tail.
  private readonly field = Buffer.alloc(8)
  private used = 0

  constructor(chunks: readonly Buffer[], bytes: number) {
    super(chunks)
    let beforeTail = bytes - this.tail.length
    for (const chunk of chunks) {
      if (beforeTail <= 0) {
        break
      }
      this.advance(chunk.subarray(0, beforeTail))
      beforeTail -= chunk.length
    }
  }

  private advance(bytes: Buffer): void {
    const start = Math.max(bytes.lastIndexOf(10), bytes.lastIndexOf(13)) + 1
    if (start > 0) {
      this.used = 0
    }
    this.used += bytes.copy(this.field, this.used, start)
  }

  override append(chunk: Buffer): void {
    this.advance(this.tail.subarray(0, chunk.length))
    if (chunk.length > this.tail.length) {
      this.advance(chunk.subarray(0, -this.tail.length))
    }
    super.append(chunk)
  }

  data(): [string, string] {
    const prefix = this.field
      .toString('utf8', 0, this.used)
      .replace(/^\uFEFF/, '')
      .slice(0, 5)
    return [
      sampledSseData(this.head.toString('utf8')),
      sampledSseData(prefix + this.tail.toString('utf8'))
    ]
  }
}

export type SseScanState = {
  afterCr: boolean
  lineEnded: boolean
  // Event ended on a chunk-final CR; a leading LF in the next chunk belongs to it.
  pendingTrailingLf: boolean
}

/** Pre-parse gate: skips `JSON.parse` when a buffer has no `array` token (any case), `pattern` key or `\u` escape. */
export function mayNeedSchemaNormalization(raw: Buffer): boolean {
  if (
    raw.includes('array') ||
    raw.includes('ARRAY') ||
    raw.includes('pattern') ||
    raw.includes('\\u')
  ) {
    return true
  }
  for (let i = 0; i <= raw.length - 5; i += 1) {
    if (
      (raw[i]! | 0x20) === 0x61 &&
      (raw[i + 1]! | 0x20) === 0x72 &&
      (raw[i + 2]! | 0x20) === 0x72 &&
      (raw[i + 3]! | 0x20) === 0x61 &&
      (raw[i + 4]! | 0x20) === 0x79
    ) {
      return true
    }
  }
  return false
}

/** Incremental O(n) SSE boundary scanner handling LF, CRLF, bare CR, and mixed endings across chunks. */
export function findNextSseEventEnd(chunk: Buffer, start: number, state: SseScanState): number {
  for (let i = start; i < chunk.length; i += 1) {
    const byte = chunk[i]
    if (byte === 0x0a) {
      if (state.afterCr) {
        state.afterCr = false
      } else if (state.lineEnded) {
        state.lineEnded = false
        return i + 1
      } else {
        state.lineEnded = true
      }
    } else if (byte === 0x0d) {
      if (state.lineEnded) {
        state.afterCr = false
        state.lineEnded = false
        if (i + 1 < chunk.length) {
          return chunk[i + 1] === 0x0a ? i + 2 : i + 1
        }
        state.pendingTrailingLf = true
        return i + 1
      }
      state.afterCr = true
      state.lineEnded = true
    } else {
      state.afterCr = false
      state.lineEnded = false
    }
  }
  return -1
}

/** Writes the LF that completes an event ending on the previous chunk's final CR; returns bytes consumed. */
export async function writeSplitTrailingLf(
  res: ServerResponse,
  chunk: Buffer,
  state: SseScanState,
  signal: AbortSignal,
  bounded: boolean
): Promise<number> {
  const split = state.pendingTrailingLf && chunk[0] === 0x0a
  state.pendingTrailingLf = false
  if (split) {
    await writeChunk(res, chunk.subarray(0, 1), signal, bounded)
  }
  return split ? 1 : 0
}
