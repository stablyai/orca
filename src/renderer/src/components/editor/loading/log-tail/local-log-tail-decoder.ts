import type { LocalLogTailReadResult } from '#shared/file-content/local-log-tail-types'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'

const LOCAL_LOG_TAIL_MAX_BYTES = 50 * 1024 * 1024

type LocalLogTailDecodeResult =
  | { kind: 'append'; content: string; hasMore: boolean }
  | { kind: 'reset' }
  | { kind: 'limit' }

export class LocalLogTailDecoder {
  readonly initialVisibleContent: string
  private byteOffset: number
  private fileIdentity: string
  private readonly decoder = new TextDecoder('utf-8')
  private lineCarry = ''
  // Why from reads only: re-encoding the snapshot need not give the file's bytes (BOM, bad UTF-8).
  private tail: string | undefined

  constructor(
    snapshotContent: string,
    /** Where the visible text ends in the file; the unfinished line after it stays hidden. */
    public completeLinesBytes: number,
    fileIdentity: string
  ) {
    const lastCompleteLineEnd = snapshotContent.lastIndexOf('\n') + 1
    this.initialVisibleContent = snapshotContent.slice(0, lastCompleteLineEnd)
    // Reread the trailing record as bytes to preserve UTF-8 code points split at snapshot EOF.
    this.byteOffset = completeLinesBytes
    this.fileIdentity = fileIdentity
  }

  get nextByteOffset(): number {
    return this.byteOffset
  }

  get expectedIdentity(): string {
    return this.fileIdentity
  }

  get expectedTail(): string | undefined {
    return this.tail
  }

  apply(result: LocalLogTailReadResult): LocalLogTailDecodeResult {
    if (result.reset) {
      return { kind: 'reset' }
    }
    if (result.nextByteOffset > LOCAL_LOG_TAIL_MAX_BYTES) {
      return { kind: 'limit' }
    }

    this.byteOffset = result.nextByteOffset
    this.fileIdentity = result.fileIdentity
    this.tail = result.tail
    const bytes = decodeBase64Bytes(result.contentBase64)
    const lastNewline = bytes.lastIndexOf(0x0a)
    if (lastNewline !== -1) {
      this.completeLinesBytes = result.nextByteOffset - bytes.length + lastNewline + 1
    }
    const decoded = this.decoder.decode(bytes, { stream: true })
    const chunkLineEnd = decoded.lastIndexOf('\n') + 1
    const previousCarryLength = this.lineCarry.length
    this.lineCarry += decoded
    // Why: the carry has no LF, so only newly decoded text can complete a record.
    const lastCompleteLineEnd = chunkLineEnd === 0 ? 0 : previousCarryLength + chunkLineEnd
    if (lastCompleteLineEnd === 0) {
      return { kind: 'append', content: '', hasMore: result.hasMore }
    }
    const content = this.lineCarry.slice(0, lastCompleteLineEnd)
    this.lineCarry = this.lineCarry.slice(lastCompleteLineEnd)
    return { kind: 'append', content, hasMore: result.hasMore }
  }
}
