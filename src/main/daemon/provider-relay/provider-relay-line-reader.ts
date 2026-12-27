import { truncate, unlink, writeFile } from 'node:fs/promises'
import { waitAtMost } from './provider-relay-bounded-wait'
import type { ProviderRelayFailure } from '../protocol/daemon-provider-relay-protocol'
import { ProviderRelayLineHead } from './provider-relay-line-head'
import { readProviderRelaySpill } from './provider-relay-read-spill'

const NEWLINE = 0x0a
/** Past this, an unfinished line moves to disk; real JSONL lines stay far below it. */
export const RELAY_LINE_SPILL_BYTES = 4 * 1024 * 1024
/** A rebuilt line this large costs that much daemon memory at once, so it is logged. */
const LARGE_LINE_WARN_BYTES = 64 * 1024 * 1024
/** One stdout line may not pass this, so no line can exhaust the daemon. */
export const RELAY_LINE_MAX_BYTES = 256 * 1024 * 1024

type LineReaderOptions = {
  /** Private scratch file for one unfinished line; removed once the line completes. */
  spillPath: string
  /** `bytes` is the line's UTF-8 size, so the spool charges what it really holds. */
  onLine: (line: string, bytes: number) => void
  /** True while disk work is in flight; the owner stops reading stdout meanwhile. */
  onBusy: (busy: boolean) => void
  spillBytes?: number
  /** Test seam; defaults to RELAY_LINE_MAX_BYTES. */
  maxLineBytes?: number
  onLargeLine?: (bytes: number) => void
  /**
   * A line was too large (other than a JSON-RPC response), or could not be read back, decoded or
   * recorded. Skipping it would leave the chat waiting on a message that never comes, so the reader
   * stops and the owner ends the agent.
   */
  onFailed: (reason: ProviderRelayLineFailure) => void
}

export type ProviderRelayLineFailure = Exclude<ProviderRelayFailure, 'spool-unreadable'>

/** A stray spill file left by a disk that never answers is swept by a later daemon. */
const DISPOSE_WAIT_MS = 2000

/**
 * Splits agent stdout into lines. A line that grows past the spill size goes to a scratch file and
 * is stitched back whole on its newline, so memory stays bounded without pausing (which would
 * deadlock a long line). A failing disk keeps the line in memory instead. Either way a line past
 * the max size ends the agent, except a JSON-RPC response: an error reply for its id takes its
 * place at once and its bytes are dropped to its newline, so only that request fails (#69346).
 */
export class ProviderRelayLineReader {
  private partial: Buffer[] = []
  private partialBytes = 0
  private spilled = false
  private spillBroken = false
  private queue: (Buffer | null)[] = []
  private draining = false
  private drainDone: Promise<void> = Promise.resolve()
  /** Bytes known to be whole in the spill file; a torn append past this is ignored. */
  private spilledBytes = 0
  private disposed = false
  private ended: (() => void) | null = null
  private readonly spillBytes: number
  private readonly maxLineBytes: number
  private readonly head = new ProviderRelayLineHead()

  constructor(private readonly options: LineReaderOptions) {
    this.spillBytes = options.spillBytes ?? RELAY_LINE_SPILL_BYTES
    this.maxLineBytes = options.maxLineBytes ?? RELAY_LINE_MAX_BYTES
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
    this.split(chunk)
  }

  /** Resolves once the last line, spilled or not, has been delivered. */
  end(): Promise<void> {
    if (this.disposed) {
      return Promise.resolve()
    }
    if (!this.spilled && !this.draining) {
      this.flushMemory()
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
      if (this.tooLarge(tail)) {
        return
      }
      if (this.head.dropping) {
        this.head.reset()
      } else {
        const line = this.partial.length === 0 ? tail : Buffer.concat([...this.partial, tail])
        this.partial = []
        this.partialBytes = 0
        this.head.reset()
        this.deliver(line)
      }
      start = newline + 1
      newline = chunk.indexOf(NEWLINE, start)
    }
    if (start < chunk.length) {
      this.hold(chunk.subarray(start))
      if (this.tooLarge()) {
        return
      }
    }
    if (!this.spillBroken && this.partialBytes >= this.spillBytes) {
      this.spilled = true
      void this.drain()
    }
  }

  private flushMemory(): void {
    if (this.head.dropping) {
      this.head.reset()
    } else if (this.partial.length > 0) {
      const line = Buffer.concat(this.partial)
      this.partial = []
      this.partialBytes = 0
      this.head.reset()
      this.deliver(line)
    }
  }

  private hold(chunk: Buffer): void {
    if (this.head.dropping) {
      return
    }
    this.head.keep(chunk, this.spilledBytes + this.partialBytes)
    this.partial.push(chunk)
    this.partialBytes += chunk.length
  }

  /**
   * The current line plus `more` passes the max size. A response is answered by its stand-in and
   * starts dropping (memory freed now, the spill file by the async caller); anything else fails the
   * reader, and true is returned.
   */
  private tooLarge(more?: Buffer): boolean {
    const bytes = this.spilledBytes + this.partialBytes + (more?.length ?? 0)
    if (this.head.dropping || bytes <= this.maxLineBytes) {
      return false
    }
    this.head.keep(more, bytes - (more?.length ?? 0))
    const standIn = this.head.drop(bytes, this.maxLineBytes)
    if (!standIn) {
      this.fail('line-too-large')
      return true
    }
    this.partial = []
    this.partialBytes = 0
    // Answered now, not at the newline, which may be gigabytes away.
    this.options.onLargeLine?.(bytes)
    this.deliver(standIn)
    return this.disposed
  }

  /** Frees a dropped response's spill file before the next line may spill. */
  private async dropSpill(): Promise<void> {
    this.spilled = false
    this.spillBroken = false
    this.spilledBytes = 0
    await unlink(this.options.spillPath).catch(() => {})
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
    this.partial = []
    this.partialBytes = 0
    this.head.reset()
    if (this.spilledBytes > 0) {
      // Nothing reads this line now; its disk is freed at once, not when the relay goes.
      this.spilledBytes = 0
      void unlink(this.options.spillPath).catch(() => {})
    }
    this.options.onFailed(reason)
    this.ended?.()
  }

  /** Stops reading and spilling, waits for disk work in flight, then removes the scratch file. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.queue = []
    await waitAtMost(this.drainDone, DISPOSE_WAIT_MS)
    await unlink(this.options.spillPath).catch(() => {})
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
          await this.finishLine(null)
          this.ended?.()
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
      // Unexpected trouble must still settle stdout's end, or the relay would never finish.
      this.fail('line-undeliverable')
    } finally {
      this.draining = false
      this.options.onBusy(false)
    }
  }

  private async spillMemory(): Promise<void> {
    // With the disk failing, held bytes stay where they are rather than being re-joined per chunk.
    if (!this.spilled || this.spillBroken || this.partial.length === 0) {
      return
    }
    const held = Buffer.concat(this.partial)
    this.partial = []
    this.partialBytes = 0
    await this.spillChunk(held)
  }

  private async spillChunk(chunk: Buffer): Promise<void> {
    // Checked before any disk work, so a stalled write can't delay the verdict on an oversized line.
    if (this.disposed || this.tooLarge(chunk)) {
      return
    }
    if (this.head.dropping) {
      await this.dropSpill()
      return
    }
    this.head.keep(chunk, this.spilledBytes + this.partialBytes)
    if (this.spillBroken) {
      this.hold(chunk)
      return
    }
    try {
      // A line's first piece replaces the file, so a leftover from a failed unlink never prefixes it.
      await writeFile(this.options.spillPath, chunk, {
        mode: 0o600,
        flag: this.spilledBytes === 0 ? 'w' : 'a'
      })
      this.spilledBytes += chunk.length
      if (this.disposed) {
        // The owner's cleanup may have run before this write created the file.
        await unlink(this.options.spillPath).catch(() => {})
      }
    } catch {
      // Disk trouble: the rest of this line stays in memory rather than being lost; a torn tail is cut.
      this.spillBroken = true
      await truncate(this.options.spillPath, this.spilledBytes).catch(() => {})
      if (this.disposed) {
        // A write that opened the file after the owner's cleanup must not leave it behind.
        await unlink(this.options.spillPath).catch(() => {})
      }
      this.hold(chunk)
    }
  }

  /** Delivers the spilled line plus its in-memory tail; null tail means stdout ended mid-line. */
  private async finishLine(tail: Buffer | null): Promise<void> {
    if (!this.spilled) {
      if (tail) {
        this.split(Buffer.concat([tail, Buffer.from('\n')]))
      } else {
        this.flushMemory()
      }
      return
    }
    if (this.tooLarge(tail ?? undefined)) {
      return
    }
    if (this.head.dropping) {
      await this.dropSpill()
      this.head.reset()
      return
    }
    const { spillPath } = this.options
    const spilledBytes = this.spilledBytes
    // Keep large tails and failed writes out of the allocation until disk I/O finishes.
    const suffix =
      spilledBytes > 0 && !this.spillBroken && tail && tail.length <= 512 * 1024 ? tail : null
    const head =
      spilledBytes === 0
        ? Buffer.alloc(0)
        : await readProviderRelaySpill(spillPath, spilledBytes, suffix)
    await unlink(spillPath).catch(() => {})
    this.spilledBytes = 0
    const held = this.partial
    this.partial = []
    this.partialBytes = 0
    this.spilled = false
    this.spillBroken = false
    this.head.reset()
    // A missing or cut-short file would yield a line without its start, which would be corrupt.
    if (head === null || head.length < spilledBytes) {
      this.fail('line-unreadable')
      return
    }
    let whole: Buffer
    try {
      whole = suffix
        ? head
        : Buffer.concat([head.subarray(0, spilledBytes), ...held, ...(tail ? [tail] : [])])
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
