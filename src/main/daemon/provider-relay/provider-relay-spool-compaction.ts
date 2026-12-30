import { createReadStream } from 'node:fs'
import { open, rename, unlink, type FileHandle } from 'node:fs/promises'
import { SPOOL_ROW_PREFIX_CHARS, scanSpoolRowSeq } from './provider-relay-spool-row'

const READ_CHUNK_BYTES = 64 * 1024

const KEEP_UNDECIDED = 0
const KEEP_DROP = 1
const KEEP_ACCEPT = 2
type KeepState = typeof KEEP_UNDECIDED | typeof KEEP_DROP | typeof KEEP_ACCEPT

/** Streams rows through, keeping those after `acked`; a row is never joined, however long. */
class RowFilter {
  bytes: number
  /** Rows left out, so the spool can debit what each was charged beyond its bytes. */
  dropped: number
  /** The start of a row too short yet to show its seq; written with the row once it is decided. */
  private undecided: string
  private keepState: KeepState
  private rowStart: number
  /** Output is written in batches, so a file of tiny rows isn't one write per row. */
  private buffered: string[]
  private bufferedChars: number
  private readonly out: FileHandle
  private readonly acked: number

  constructor(out: FileHandle, acked: number) {
    this.out = out
    this.acked = acked
    this.bytes = 0
    this.dropped = 0
    this.undecided = ''
    this.keepState = KEEP_UNDECIDED
    this.rowStart = 0
    this.buffered = []
    this.bufferedChars = 0
  }

  isAtRowStart(): boolean {
    return this.keepState === KEEP_UNDECIDED && this.undecided.length === 0
  }

  /** Fast path for complete rows inside one chunk (coalesces contiguous kept rows into one write). */
  async processCompleteRows(chunk: string, startOffset: number): Promise<number> {
    const chunkLen = chunk.length
    let start = startOffset
    let keptStart = -1
    let keptEnd = -1

    while (start < chunkLen) {
      const newline = chunk.indexOf('\n', start)
      if (newline === -1) {
        break
      }
      const seq = scanSpoolRowSeq(chunk, start, newline)
      if (seq !== -1 && seq > this.acked) {
        if (keptStart === -1) {
          keptStart = start
        }
        keptEnd = newline + 1
      } else {
        if (keptStart !== -1) {
          const flushPromise = this.appendCompleteSpan(chunk.slice(keptStart, keptEnd))
          if (flushPromise !== undefined) {
            await flushPromise
          }
          keptStart = -1
        }
        this.dropped++
      }
      start = newline + 1
    }

    if (keptStart !== -1) {
      const flushPromise = this.appendCompleteSpan(chunk.slice(keptStart, keptEnd))
      if (flushPromise !== undefined) {
        await flushPromise
      }
    }
    return start
  }

  private appendCompleteSpan(span: string): Promise<void> | undefined {
    this.buffered.push(span)
    this.bufferedChars += span.length
    this.bytes += Buffer.byteLength(span)
    this.rowStart = this.bytes
    return this.bufferedChars >= READ_CHUNK_BYTES ? this.flush() : undefined
  }

  async piece(piece: string, endsRow: boolean): Promise<void> {
    let text = piece
    if (this.keepState === KEEP_UNDECIDED) {
      text = this.undecided.length > 0 ? this.undecided + piece : piece
      if (text.length < SPOOL_ROW_PREFIX_CHARS && !endsRow) {
        this.undecided = text
        return
      }
      this.undecided = ''
      const seq = scanSpoolRowSeq(text, 0, Math.min(text.length, SPOOL_ROW_PREFIX_CHARS))
      const keep = seq !== -1 && seq > this.acked
      this.keepState = keep ? KEEP_ACCEPT : KEEP_DROP
      if (!keep) {
        this.dropped++
      }
    }
    if (this.keepState === KEEP_ACCEPT && text.length > 0) {
      const flushPromise = this.write(text)
      if (flushPromise !== undefined) {
        await flushPromise
      }
    }
    if (endsRow) {
      if (this.keepState === KEEP_ACCEPT) {
        const flushPromise = this.write('\n')
        if (flushPromise !== undefined) {
          await flushPromise
        }
      }
      this.keepState = KEEP_UNDECIDED
      this.rowStart = this.bytes
    }
  }

  /** A last row with no newline was torn by a failed write; what was written of it is cut off. */
  async end(): Promise<void> {
    await this.flush()
    if (this.bytes > this.rowStart) {
      await this.out.truncate(this.rowStart)
      this.bytes = this.rowStart
    }
  }

  private write(text: string): Promise<void> | undefined {
    this.buffered.push(text)
    this.bufferedChars += text.length
    this.bytes += Buffer.byteLength(text)
    return this.bufferedChars >= READ_CHUNK_BYTES ? this.flush() : undefined
  }

  private async flush(): Promise<void> {
    if (this.buffered.length > 0) {
      const text = this.buffered.join('')
      this.buffered = []
      this.bufferedChars = 0
      await this.out.appendFile(text)
    }
  }
}

/**
 * Rewrites the spool file with only rows after `acked`, so a file kept open across acks (lines kept
 * for a restart) never grows past what is still kept. It streams in chunks and yields between them,
 * so no file or row size holds the daemon's event loop. Returns the file's size before and after,
 * and how many rows it left out.
 */
export async function compactSpoolFile(
  path: string,
  acked: number
): Promise<{ before: number; after: number; dropped: number }> {
  const next = `${path}.compact`
  const out = await open(next, 'w', 0o600)
  const rows = new RowFilter(out, acked)
  let before = 0
  try {
    for await (const rawChunk of createReadStream(path, {
      encoding: 'utf8',
      highWaterMark: READ_CHUNK_BYTES
    })) {
      const chunk = typeof rawChunk === 'string' ? rawChunk : String(rawChunk)
      before += Buffer.byteLength(chunk)
      let start = 0
      if (!rows.isAtRowStart()) {
        const newline = chunk.indexOf('\n')
        if (newline === -1) {
          await rows.piece(chunk, false)
          continue
        }
        await rows.piece(chunk.slice(0, newline), true)
        start = newline + 1
      }
      start = await rows.processCompleteRows(chunk, start)
      if (start < chunk.length) {
        await rows.piece(chunk.slice(start), false)
      }
    }
    await rows.end()
    await out.close()
    await rename(next, path)
  } catch (error) {
    await out.close().catch(() => {})
    await unlink(next).catch(() => {})
    throw error
  }
  return { before, after: rows.bytes, dropped: rows.dropped }
}
