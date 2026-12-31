import { classifyJsonRpcPrefix } from '#shared/json-stream/json-rpc-record-prefix'
import { oversizedResponseLine } from '#shared/json-stream/json-rpc-oversized-response'

/** Enough of a line's start to read its JSON-RPC envelope. */
const LINE_HEAD_BYTES = 64 * 1024

/** One line's first bytes, so a line past the max size that is a JSON-RPC response can be dropped. */
export class ProviderRelayLineHead {
  private readonly parts: Buffer[]
  private bytes: number
  /** The current line is an oversized response whose bytes are thrown away up to its newline. */
  dropping: boolean

  constructor() {
    this.parts = []
    this.bytes = 0
    this.dropping = false
  }

  /** Copies `chunk` when it starts at line offset `at`, so re-held bytes are never doubled. */
  keep(chunk: Buffer | undefined, at: number): void {
    if (chunk !== undefined && this.bytes < LINE_HEAD_BYTES && this.bytes === at) {
      // A view, not a copy: stdout chunks are never reused, and the line holds them anyway.
      const piece = chunk.subarray(0, LINE_HEAD_BYTES - this.bytes)
      this.parts.push(piece)
      this.bytes += piece.length
    }
  }

  /** Starts dropping a response that reached `bytes`; returns the error reply that stands in for it, or null for anything else. */
  drop(bytes: number, maxBytes: number): Buffer | null {
    const envelope = classifyJsonRpcPrefix(Buffer.concat(this.parts).toString('utf8'))
    if (envelope.kind !== 'response') {
      return null
    }
    this.parts.length = 0
    this.dropping = true
    return Buffer.from(oversizedResponseLine(envelope.id, bytes, maxBytes))
  }

  reset(): void {
    this.parts.length = 0
    this.bytes = 0
    this.dropping = false
  }
}
