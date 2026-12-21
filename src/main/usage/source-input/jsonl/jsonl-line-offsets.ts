/** Resume after complete JSONL lines using raw byte offsets; readline hides terminators and would miscount CRLF transcripts. */
import { createReadStream } from 'node:fs'
import type { JsonlFileReader } from './jsonl-file-checkpoint'
import { readJsonlSnapshotRange, releaseJsonlReadStream } from './jsonl-file-snapshot'

const READ_CHUNK_BYTES = 64 * 1024
const LINE_FEED = 0x0a
const CARRIAGE_RETURN = 0x0d

// endOffset includes the terminator. An unterminated final line may still grow.
type JsonlLineVisitor = (line: string, endOffset: number, terminated: boolean) => undefined

function decodeLine(pieces: Buffer[]): string {
  const raw = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces)
  const end = raw.at(-1) === CARRIAGE_RETURN ? raw.length - 1 : raw.length
  return raw.toString('utf-8', 0, end)
}

export async function visitJsonlLinesFromOffset(
  filePath: string,
  startOffset: number,
  visit: JsonlLineVisitor,
  reader?: JsonlFileReader
): Promise<void> {
  await reader?.prepareRead(startOffset)
  if (reader && reader.stats.size <= startOffset) {
    return
  }
  const pending: Buffer[] = []
  let pendingBytes = 0
  let endOffset = startOffset

  const consume = (chunk: Buffer, allowReuse = false): Buffer | undefined => {
    let searchFrom = 0
    for (;;) {
      const lineFeedIndex = chunk.indexOf(LINE_FEED, searchFrom)
      if (lineFeedIndex === -1) {
        break
      }
      endOffset += pendingBytes + (lineFeedIndex - searchFrom) + 1
      let line: string
      if (pendingBytes === 0) {
        const crlf = lineFeedIndex > searchFrom && chunk[lineFeedIndex - 1] === CARRIAGE_RETURN
        line = chunk.toString('utf-8', searchFrom, crlf ? lineFeedIndex - 1 : lineFeedIndex)
      } else {
        pending.push(chunk.subarray(searchFrom, lineFeedIndex))
        line = decodeLine(pending)
        pending.length = 0
        pendingBytes = 0
      }
      searchFrom = lineFeedIndex + 1
      visit(line, endOffset, true)
    }
    // Copy a short suffix before reusing its buffer. Long lines keep the chunk instead.
    const reuse = allowReuse && searchFrom >= chunk.length / 2
    if (searchFrom < chunk.length) {
      const remainder = chunk.subarray(searchFrom)
      pending.push(reuse ? Buffer.from(remainder) : remainder)
      pendingBytes += remainder.length
    }
    return reuse ? chunk : undefined
  }

  if (reader) {
    let scratch: Buffer | undefined
    let start = startOffset
    while (start < reader.stats.size) {
      const end = Math.min(reader.stats.size, start + READ_CHUNK_BYTES)
      const chunk = await readJsonlSnapshotRange(
        filePath,
        reader.handle,
        reader.stats,
        start,
        end,
        scratch
      )
      if (!chunk) {
        // An invalidated snapshot can leave a partial line that isn't the file's tail.
        return
      }
      reader.onChunk(chunk)
      scratch = consume(chunk, !reader.snapshotChunks && end < reader.stats.size)
      start = end
    }
  } else {
    const stream = createReadStream(filePath, { start: startOffset })
    try {
      for await (const chunk of stream) {
        consume(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
    } finally {
      await releaseJsonlReadStream(stream)
    }
  }

  if (pendingBytes > 0) {
    visit(decodeLine(pending), endOffset + pendingBytes, false)
  }
}
