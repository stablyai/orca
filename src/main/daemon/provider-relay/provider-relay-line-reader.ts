import { waitAtMost } from './provider-relay-bounded-wait'
import {
  buildOversizedResponseBuffer,
  extractOversizedResponseId,
  OVERSIZED_PREFIX_MAX_BYTES,
  OversizedResponseDiscarder
} from './provider-relay-line-oversize'
import {
  ProviderRelaySpillFile,
  type LineReaderOptions,
  type ProviderRelayLineFailure
} from './provider-relay-line-spill'

export type { ProviderRelayLineFailure }

const NEWLINE = 0x0a
/** Past this, an unfinished line moves to disk; real JSONL lines stay far below it. */
export const RELAY_LINE_SPILL_BYTES = 4 * 1024 * 1024
/** A rebuilt line this large costs that much daemon memory at once, so it is logged. */
const LARGE_LINE_WARN_BYTES = 64 * 1024 * 1024
/** One stdout line may not pass this; past it non-response lines end the agent. */
export const RELAY_LINE_MAX_BYTES = 256 * 1024 * 1024
/** A stray spill file left by a disk that never answers is swept by a later daemon. */
const DISPOSE_WAIT_MS = 2000

/**
 * Splits agent stdout into lines. A line that grows past the spill size goes to a scratch file and
 * is stitched back whole on its newline, so memory stays bounded without pausing (which would
 * deadlock a long line). Oversized JSON-RPC responses are discarded in O(1) memory and replaced
 * with a synthetic JSON-RPC error so the agent stays alive; other oversized lines end the agent.
 */
export class ProviderRelayLineReader {
  private partial: Buffer[] = []
  private partialBytes = 0
  private spilled = false
  private queue: (Buffer | null)[] = []
  private draining = false
  private drainDone: Promise<void> = Promise.resolve()
  /** Leading bytes captured on first spill so an oversized JSON-RPC response can be identified. */
  private linePrefix: string | null = null
  private readonly discarder = new OversizedResponseDiscarder()
  private readonly spillFile: ProviderRelaySpillFile
  private disposed = false
  private ended: (() => void) | null = null
  private readonly spillBytes: number
  private readonly maxLineBytes: number

  constructor(private readonly options: LineReaderOptions) {
    this.spillBytes = options.spillBytes ?? RELAY_LINE_SPILL_BYTES
    this.maxLineBytes = options.maxLineBytes ?? RELAY_LINE_MAX_BYTES
    this.spillFile = new ProviderRelaySpillFile(options.spillPath)
  }

  push(chunk: Buffer): void {
    if (this.disposed) {
      return
    }
    if (this.spilled || this.draining) {
      this.queue.push(chunk)
      void this.drain()
      return
    }
    if (this.discarder.isActive) {
      this.discardChunk(chunk)
      return
    }
    this.split(chunk)
  }

  /** Resolves once the last line, spilled or not, has been delivered. */
  end(): Promise<void> {
    if (this.disposed) {
      return Promise.resolve()
    }
    if (!this.spilled && !this.draining) {
      this.finishUnspilled(null)
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.ended = resolve
      this.queue.push(null)
      void this.drain()
    })
  }

  private split(chunk: Buffer): void {
    let start = 0
    let newline = chunk.indexOf(NEWLINE, start)
    while (newline !== -1) {
      const tail = chunk.subarray(start, newline)
      const totalBytes = this.partialBytes + tail.length
      if (totalBytes > this.maxLineBytes) {
        if (!this.handleOversized(totalBytes, tail, true)) {
          return
        }
        start = newline + 1
        newline = chunk.indexOf(NEWLINE, start)
        continue
      }
      const line = this.partial.length === 0 ? tail : Buffer.concat([...this.partial, tail])
      this.resetLineState()
      this.deliver(line)
      start = newline + 1
      newline = chunk.indexOf(NEWLINE, start)
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start)
      this.partial.push(rest)
      this.partialBytes += rest.length
      if (this.partialBytes > this.maxLineBytes) {
        this.handleOversized(this.partialBytes, undefined, false)
        return
      }
    }
    if (!this.spillFile.broken && this.partialBytes >= this.spillBytes) {
      this.spilled = true
      void this.drain()
    }
  }

  private resetLineState(unlinkSpill = false): void {
    this.partial = []
    this.partialBytes = 0
    this.linePrefix = null
    this.spilled = false
    this.spillFile.reset(unlinkSpill)
  }

  private handleOversized(
    totalBytes: number,
    extra: Buffer | undefined,
    complete: boolean
  ): boolean {
    const responseId = extractOversizedResponseId(this.linePrefix, this.partial, extra)
    if (responseId === null) {
      this.fail('line-too-large')
      return false
    }
    this.resetLineState(true)
    if (complete) {
      this.deliverOversizedResponse(responseId, totalBytes)
      return !this.disposed
    }
    this.discarder.start(responseId, totalBytes)
    return true
  }

  private discardChunk(chunk: Buffer): void {
    const completed = this.discarder.push(chunk)
    if (completed === null) {
      return
    }
    this.deliverOversizedResponse(completed.id, completed.observedBytes)
    if (completed.rest !== null && !this.disposed) {
      this.split(completed.rest)
    }
  }

  private finishUnspilled(tail: Buffer | null): void {
    if (this.discarder.isActive) {
      const completed = this.discarder.finish()
      if (completed !== null) {
        this.deliverOversizedResponse(completed.id, completed.observedBytes)
      }
      return
    }
    if (tail) {
      this.split(Buffer.concat([tail, Buffer.from('\n')]))
    } else if (this.partial.length > 0) {
      const line = Buffer.concat(this.partial)
      this.resetLineState()
      this.deliver(line)
    }
  }

  private deliverOversizedResponse(id: number, observedBytes: number): void {
    if (this.disposed) {
      return
    }
    this.options.onLargeLine?.(observedBytes)
    this.deliver(buildOversizedResponseBuffer(id, observedBytes, this.maxLineBytes))
  }

  private deliver(line: Buffer): void {
    if (this.disposed) {
      return
    }
    try {
      this.options.onLine(line.toString('utf8'), line.length)
    } catch {
      this.fail('line-undeliverable')
    }
  }

  /** Stops for good: nothing after a missing line may be delivered, or the chat would read out of order. */
  private fail(reason: ProviderRelayLineFailure): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.queue = []
    this.discarder.clear()
    this.resetLineState(true)
    this.options.onFailed(reason)
    this.ended?.()
  }

  /** Stops reading and spilling, waits for disk work in flight, then removes the scratch file. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.queue = []
    this.linePrefix = null
    this.discarder.clear()
    await waitAtMost(this.drainDone, DISPOSE_WAIT_MS)
    await this.spillFile.unlink()
    this.ended?.()
  }

  private drain(): Promise<void> {
    if (!this.draining) {
      this.drainDone = this.runDrain()
    }
    return this.drainDone
  }

  private async runDrain(): Promise<void> {
    this.draining = true
    this.options.onBusy(true)
    try {
      await this.spillMemory()
      while (this.queue.length > 0 && !this.disposed) {
        const chunk = this.queue.shift() ?? null
        if (chunk === null) {
          if (this.discarder.isActive) {
            this.finishUnspilled(null)
          } else {
            await this.finishLine(null)
          }
          this.ended?.()
          continue
        }
        if (this.discarder.isActive) {
          this.discardChunk(chunk)
          await this.spillMemory()
          continue
        }
        if (!this.spilled) {
          this.split(chunk)
          await this.spillMemory()
          continue
        }
        const newline = chunk.indexOf(NEWLINE)
        if (newline === -1) {
          await this.spillChunk(chunk)
          continue
        }
        await this.finishLine(chunk.subarray(0, newline))
        this.split(chunk.subarray(newline + 1))
        await this.spillMemory()
      }
    } catch {
      this.fail('line-undeliverable')
    } finally {
      this.draining = false
      this.options.onBusy(false)
    }
  }

  private async spillMemory(): Promise<void> {
    if (!this.spilled || this.spillFile.broken || this.partial.length === 0) {
      return
    }
    const held = Buffer.concat(this.partial)
    if (this.linePrefix === null && this.spillFile.bytes === 0) {
      this.linePrefix = held
        .subarray(0, Math.min(held.length, OVERSIZED_PREFIX_MAX_BYTES))
        .toString('utf8')
    }
    this.partial = []
    this.partialBytes = 0
    await this.spillChunk(held)
  }

  private async spillChunk(chunk: Buffer): Promise<void> {
    if (this.disposed) {
      return
    }
    const totalBytes = this.spillFile.bytes + this.partialBytes + chunk.length
    if (totalBytes > this.maxLineBytes) {
      this.handleOversized(totalBytes, chunk, false)
      return
    }
    if (!(await this.spillFile.append(chunk, () => this.disposed))) {
      this.partial.push(chunk)
      this.partialBytes += chunk.length
    }
  }

  /** Delivers the spilled line plus its in-memory tail; null tail means stdout ended mid-line. */
  private async finishLine(tail: Buffer | null): Promise<void> {
    if (!this.spilled) {
      this.finishUnspilled(tail)
      return
    }
    const totalBytes = this.spillFile.bytes + this.partialBytes + (tail?.length ?? 0)
    if (totalBytes > this.maxLineBytes) {
      this.handleOversized(totalBytes, tail ?? undefined, true)
      return
    }
    const head = await this.spillFile.readAll()
    await this.spillFile.unlink()
    const spilledBytes = this.spillFile.bytes
    const held = this.partial
    this.resetLineState()
    if (head === null || head.length < spilledBytes) {
      this.fail('line-unreadable')
      return
    }
    let whole: Buffer
    try {
      whole = Buffer.concat([head.subarray(0, spilledBytes), ...held, ...(tail ? [tail] : [])])
    } catch {
      this.fail('line-undeliverable')
      return
    }
    if (whole.length > LARGE_LINE_WARN_BYTES) {
      this.options.onLargeLine?.(whole.length)
    }
    this.deliver(whole)
  }
}
