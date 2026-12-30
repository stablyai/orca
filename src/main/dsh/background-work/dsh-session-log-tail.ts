import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { splitTranscriptStreamLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import {
  isDeterministicZstdDecodeError,
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../native-chat/transcript-streaming/transcript-zstd-decompression'

/** Tool output can be huge; nothing read here needs a longer record. */
const MAX_RECORD_BYTES = 1024 * 1024

const recordSchema = lazyZodSchema(() =>
  z.looseObject({ type: z.string(), seq: z.number(), time: z.number() })
)
export type DshLogRecord = z.infer<typeof recordSchema>

/** How a turn or a workflow run ended; every other word is a failure. */
export const DSH_END_STATES: Readonly<Record<string, 'completed' | 'stopped' | undefined>> = {
  completed: 'completed',
  cancelled: 'stopped',
  aborted: 'stopped',
  interrupted: 'stopped'
}

/** Hands over what DeepSeek Harness adds to one session log, record by record; nothing is held. */
export class DshSessionLogTail {
  private path: string | null = null
  private file = 0
  private offset = 0
  private size = 0
  /** The size a read last ended at without reaching its end. */
  private stuck = -1
  /** The next read may see records again. */
  private again = false
  /** The last record handed over, so a log read again repeats none. */
  private last = { time: 0, seq: -1 }

  constructor(
    private readonly locate: () => Promise<string | null>,
    private readonly signal: AbortSignal
  ) {}

  /** Starts after what the log holds now. */
  async skip(): Promise<void> {
    if (await this.look()) {
      this.offset = this.size
    }
  }

  /** False when there is no log. */
  async read(
    keep: (line: string) => boolean,
    take: (record: DshLogRecord, line: string) => void
  ): Promise<boolean> {
    if (!(await this.look())) {
      return false
    }
    const { path, offset, size } = this
    if (!path || size === offset || size === this.stuck) {
      return true
    }
    const compressed = isZstdTranscriptPath(path)
    const raw = createReadStream(path, { start: offset, end: size - 1, signal: this.signal })
    let consumed = 0
    try {
      const stream = compressed ? zstdTranscriptStream(raw) : raw
      for await (const { line, byteLength, terminated } of splitTranscriptStreamLines(
        stream,
        MAX_RECORD_BYTES
      )) {
        if (terminated) {
          consumed += byteLength
          this.hand(line, keep, take)
        }
      }
    } catch (error) {
      if (this.signal.aborted || isUnfinishedFrame(error)) {
        // The last frame is still being written: once the log grows, read on from here.
        this.stuck = size
        this.again = true
        return true
      }
      if (offset === 0 || !isDeterministicZstdDecodeError(error)) {
        throw error
      }
      this.restart()
      return true
    }
    this.offset = compressed ? size : offset + consumed
    this.again = false
    return true
  }

  private hand(
    line: string,
    keep: (line: string) => boolean,
    take: (record: DshLogRecord, line: string) => void
  ): void {
    const record = keep(line) ? recordSchema.safeParse(parseJsonObject(line)).data : undefined
    const { time, seq } = this.last
    const known = this.again && record && (record.time - time || record.seq - seq) <= 0
    if (record && !known) {
      this.last = { time: record.time, seq: record.seq }
      take(record, line)
    }
  }

  private restart(): void {
    this.offset = 0
    this.stuck = -1
    this.again = true
  }

  /** Finds the log again when it is gone, and starts over when another one took its place. */
  private async look(): Promise<boolean> {
    this.path ??= await this.locate()
    const file = this.path ? await stat(this.path).catch(() => null) : null
    if (!file) {
      this.path = null
      return false
    }
    if (this.file !== 0 && (file.ino !== this.file || file.size < this.offset)) {
      this.restart()
    }
    this.file = file.ino
    this.size = file.size
    return true
  }
}

const isUnfinishedFrame = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'Z_BUF_ERROR'
