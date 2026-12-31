import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatDecodedMessages,
  type NativeChatDecodedLine
} from '../transcript-decoding/transcript-decoded-line'
import { transcriptFallbackId } from './transcript-fallback-id'
import { inTranscriptFileOrder } from './transcript-file-order'

type TranscriptDecoder = (line: string, fallbackId: string) => NativeChatDecodedLine

export async function decodeTranscriptStream(
  stream: Readable,
  filePath: string,
  start: number,
  decode: TranscriptDecoder,
  includeTrailingLine: boolean,
  maxRecordBytes = Infinity,
  sourceOrder = false
): Promise<{ messages: NativeChatMessage[]; consumedBytes: number }> {
  const messages: NativeChatMessage[] = []
  let consumedBytes = 0
  let latest = Number.NEGATIVE_INFINITY
  const framer = createTranscriptLineFramer((line, byteLength, terminated) => {
    if (terminated || includeTrailingLine) {
      decodeLine(line, consumedBytes)
      consumedBytes += byteLength
    }
  }, maxRecordBytes)
  for await (const chunk of stream) {
    framer.write(chunk)
  }
  framer.end()

  return { messages, consumedBytes }

  function decodeLine(rawLine: string, relativeOffset: number): void {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line) {
      return
    }
    const decoded = decode(line, transcriptFallbackId(filePath, start + relativeOffset))
    for (const [index, message] of nativeChatDecodedMessages(decoded).entries()) {
      const ordered = inTranscriptFileOrder(
        message,
        latest,
        sourceOrder ? start + relativeOffset : undefined,
        sourceOrder ? index : undefined
      )
      latest = ordered.latest
      messages.push(ordered.message)
    }
  }
}

type OversizedLine = (head: string, prefix: (limit: number) => string) => string | undefined

type TranscriptLine = { line: string; byteLength: number; terminated: boolean }

/**
 * `oversizedLine` may return a stand-in for an over-limit record, which is then counted, not buffered.
 * Otherwise `dropBulk` may cut payloads out of its text; it must accept text cut anywhere and its own output.
 */
export async function* splitTranscriptStreamLines(
  stream: AsyncIterable<Buffer | string>,
  maxRecordBytes = Infinity,
  oversizedLine?: OversizedLine,
  dropBulk?: (text: string) => string
): AsyncGenerator<TranscriptLine> {
  let records: TranscriptLine[] = []
  const framer = createTranscriptLineFramer(
    (line, byteLength, terminated) => {
      records.push({ line, byteLength, terminated })
    },
    maxRecordBytes,
    oversizedLine,
    dropBulk
  )
  for await (const chunk of stream) {
    framer.write(chunk)
    for (const record of records) {
      yield record
    }
    records = []
  }
  framer.end()
  for (const record of records) {
    yield record
  }
}

/** Splits only on LF: readline also breaks on U+2028/U+2029, which JSON strings hold unescaped. */
export async function* readTranscriptLines(
  stream: AsyncIterable<Buffer | string>
): AsyncGenerator<string> {
  let lines: string[] = []
  const framer = createTranscriptLineFramer((line, _byteLength, terminated) => {
    if (terminated || line) {
      lines.push(line.endsWith('\r') ? line.slice(0, -1) : line)
    }
  })
  for await (const chunk of stream) {
    framer.write(chunk)
    yield* lines
    lines = []
  }
  framer.end()
  yield* lines
}

/** Frame chunks synchronously so native decoding avoids a promise per record. */
function createTranscriptLineFramer(
  emit: (line: string, byteLength: number, terminated: boolean) => void,
  maxRecordBytes = Infinity,
  oversizedLine?: OversizedLine,
  dropBulk?: (text: string) => string
): { write(chunk: Buffer | string): void; end(): void } {
  const decoder = new StringDecoder('utf8')
  let pending: string[] = []
  let pendingBytes = 0
  let droppedBytes = 0
  let standIn: string | undefined
  return { write, end }

  function write(chunk: Buffer | string): void {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    let lineStart = 0
    let newlineIndex = text.indexOf('\n')
    while (newlineIndex !== -1) {
      let segment = text.slice(lineStart, newlineIndex + 1)
      checkRecordBytes(segment.slice(0, -1))
      if (standIn !== undefined) {
        emit(standIn, pendingBytes + 1, true)
        standIn = undefined
        pending = []
      } else {
        if (pending.length > 0) {
          pending.push(segment)
          segment = pending.join('')
          pending = []
        }
        emitLine(segment.slice(0, -1), Buffer.byteLength(segment, 'utf8'), pendingBytes + 1, true)
      }
      pendingBytes = 0
      droppedBytes = 0
      lineStart = newlineIndex + 1
      newlineIndex = text.indexOf('\n', lineStart)
    }
    if (lineStart < text.length) {
      const segment = text.slice(lineStart)
      checkRecordBytes(segment)
      if (standIn !== undefined) {
        // Keep only the last fragment, which the surrogate check needs.
        pending = []
      }
      pending.push(segment)
    }
  }

  function checkRecordBytes(segment: string): void {
    if (maxRecordBytes === Infinity) {
      return
    }
    pendingBytes += Buffer.byteLength(segment, 'utf8')
    const previous = pending.at(-1)
    // Separately encoded surrogate halves become one four-byte codepoint when joined.
    if (previous && /[\uD800-\uDBFF]$/.test(previous) && /^[\uDC00-\uDFFF]/.test(segment)) {
      pendingBytes -= 2
    }
    if (pendingBytes - droppedBytes > maxRecordBytes && standIn === undefined) {
      if (!droppedBytes && oversizedLine) {
        const fragments = [...pending, segment]
        standIn = oversizedLine(recordHead(fragments, 1024), (limit) =>
          recordHead(fragments, limit)
        )
      }
      if (standIn !== undefined) {
        pending = []
      } else if (!dropPendingBulk()) {
        throw new Error(`Session transcript record exceeds ${maxRecordBytes} byte limit`)
      }
    }
  }

  function dropPendingBulk(): boolean {
    if (!dropBulk || pending.length === 0) {
      return false
    }
    const text = pending.join('')
    const kept = dropBulk(text)
    const dropped = Buffer.byteLength(text, 'utf8') - Buffer.byteLength(kept, 'utf8')
    pending = [kept]
    droppedBytes += dropped
    // Requiring half back each time keeps the rescans linear in the record's size.
    return dropped >= maxRecordBytes / 2
  }

  function emitLine(
    line: string,
    byteLength: number,
    sourceBytes: number,
    terminated: boolean
  ): void {
    if (droppedBytes && dropBulk) {
      emit(dropBulk(line), sourceBytes, terminated)
    } else {
      emit(line, byteLength, terminated)
    }
  }

  function end(): void {
    const tail = decoder.end()
    if (tail) {
      checkRecordBytes(tail)
      pending.push(tail)
    }
    if (standIn !== undefined) {
      emit(standIn, pendingBytes, false)
      standIn = undefined
      pending = []
      return
    }
    const line = pending.join('')
    emitLine(line, Buffer.byteLength(line, 'utf8'), pendingBytes, false)
    pending = []
  }
}

function recordHead(fragments: string[], limit: number): string {
  let head = ''
  for (const fragment of fragments) {
    if (head.length >= limit) {
      break
    }
    head += fragment.slice(0, limit - head.length)
  }
  return head
}
