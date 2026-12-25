export type BatchBlobOutcome =
  | { kind: 'blob'; buffer: Buffer }
  | { kind: 'too-large' }
  | { kind: 'fallback' }

type ParserState =
  | { mode: 'header' }
  | {
      mode: 'body'
      objectType: string
      expectedBytes: number
      bodyChunks: Buffer[]
      collected: number
    }

const MAX_HEADER_BYTES = 8 * 1024
const VALID_OBJECT_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const VALID_DECIMAL_SIZE_RE = /^\d+$/
const VALID_OBJECT_TYPES = new Set(['blob', 'tree', 'commit', 'tag'])

function parseBatchHeader(
  line: string
):
  | { kind: 'object'; objectType: string; size: number }
  | { kind: 'fallback' }
  | { kind: 'desync' } {
  if (
    line.endsWith(' missing') ||
    line.endsWith(' ambiguous') ||
    line.endsWith(' submodule') ||
    line.endsWith(' excluded')
  ) {
    return { kind: 'fallback' }
  }
  const parts = line.split(' ')
  if (
    parts.length !== 3 ||
    !VALID_OBJECT_OID_RE.test(parts[0]) ||
    !VALID_OBJECT_TYPES.has(parts[1]) ||
    !VALID_DECIMAL_SIZE_RE.test(parts[2])
  ) {
    return { kind: 'desync' }
  }
  const size = Number.parseInt(parts[2], 10)
  if (!Number.isSafeInteger(size) || size < 0) {
    return { kind: 'desync' }
  }
  return { kind: 'object', objectType: parts[1], size }
}

export type BatchParseStep =
  | { kind: 'need-more' }
  | { kind: 'resolved'; outcome: BatchBlobOutcome }
  | { kind: 'too-large-abort'; outcome: BatchBlobOutcome }
  | { kind: 'desync' }

/** Incremental raw-byte parser for `git cat-file --batch` stdout frames. */
export class GitCatFileBatchParser {
  private state: ParserState = { mode: 'header' }
  private buffer: Buffer = Buffer.alloc(0)

  get hasBufferedBytes(): boolean {
    return this.buffer.length > 0
  }

  push(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
  }

  reset(): void {
    this.state = { mode: 'header' }
    this.buffer = Buffer.alloc(0)
  }

  step(maxBytes: number): BatchParseStep {
    if (this.state.mode === 'header') {
      const nl = this.buffer.indexOf(0x0a)
      if (nl === -1) {
        return this.buffer.length > MAX_HEADER_BYTES ? { kind: 'desync' } : { kind: 'need-more' }
      }
      if (nl > MAX_HEADER_BYTES) {
        return { kind: 'desync' }
      }
      const headerLine = this.buffer.subarray(0, nl).toString('utf8').replace(/\r$/, '')
      this.buffer = this.buffer.subarray(nl + 1)
      const parsed = parseBatchHeader(headerLine)
      if (parsed.kind === 'fallback') {
        return { kind: 'resolved', outcome: { kind: 'fallback' } }
      }
      if (parsed.kind === 'desync') {
        return { kind: 'desync' }
      }
      if (parsed.size > maxBytes) {
        return {
          kind: 'too-large-abort',
          outcome: parsed.objectType === 'blob' ? { kind: 'too-large' } : { kind: 'fallback' }
        }
      }
      this.state = {
        mode: 'body',
        objectType: parsed.objectType,
        expectedBytes: parsed.size,
        bodyChunks: [],
        collected: 0
      }
    }

    const neededWithTrail = this.state.expectedBytes + 1 - this.state.collected
    if (this.buffer.length < neededWithTrail) {
      if (this.buffer.length > 0) {
        this.state.bodyChunks.push(this.buffer)
        this.state.collected += this.buffer.length
        this.buffer = Buffer.alloc(0)
      }
      return { kind: 'need-more' }
    }
    const slice = this.buffer.subarray(0, neededWithTrail)
    this.buffer = this.buffer.subarray(neededWithTrail)
    this.state.bodyChunks.push(slice)
    const singleChunk = this.state.bodyChunks.length === 1
    const full = singleChunk
      ? this.state.bodyChunks[0]
      : Buffer.concat(this.state.bodyChunks, this.state.expectedBytes + 1)
    if (full[this.state.expectedBytes] !== 0x0a) {
      return { kind: 'desync' }
    }
    const payload = full.subarray(0, this.state.expectedBytes)
    // Only a single chunk can still alias stdout.
    const outcome: BatchBlobOutcome =
      this.state.objectType === 'blob'
        ? { kind: 'blob', buffer: singleChunk ? Buffer.from(payload) : payload }
        : { kind: 'fallback' }
    this.state = { mode: 'header' }
    return { kind: 'resolved', outcome }
  }
}
