import { classifyJsonRpcPrefix } from '../../../shared/json-stream/json-rpc-record-prefix'
import { formatOversizedJsonRpcResponse } from '../../../shared/json-stream/json-rpc-oversized-response'

const NEWLINE = 0x0a
/** Leading bytes retained to classify an oversized line as a JSON-RPC response without buffering it. */
export const OVERSIZED_PREFIX_MAX_BYTES = 64 * 1024

/** Reads up to OVERSIZED_PREFIX_MAX_BYTES from buffered chunks into a UTF-8 prefix string. */
export function readLeadingUtf8Prefix(chunks: readonly Buffer[], extra?: Buffer): string {
  const parts: Buffer[] = []
  let remaining = OVERSIZED_PREFIX_MAX_BYTES
  const sources = extra ? [...chunks, extra] : chunks
  for (const part of sources) {
    if (remaining <= 0) {
      break
    }
    if (part.length <= remaining) {
      parts.push(part)
      remaining -= part.length
    } else {
      parts.push(part.subarray(0, remaining))
      remaining = 0
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/** Extracts a JSON-RPC response id from a line's leading prefix, or null if it is not a response. */
export function extractOversizedResponseId(
  cachedPrefix: string | null,
  partial: readonly Buffer[],
  extra?: Buffer
): number | null {
  const prefix = cachedPrefix ?? readLeadingUtf8Prefix(partial, extra)
  const classification = classifyJsonRpcPrefix(prefix)
  return classification.kind === 'response' ? classification.id : null
}

export type CompletedOversizedResponse = {
  id: number
  observedBytes: number
  rest: Buffer | null
}

/**
 * Tracks an oversized JSON-RPC response line whose remaining bytes are being discarded until its
 * terminating newline (or EOF) so the relay keeps the provider process alive in O(1) memory.
 */
export class OversizedResponseDiscarder {
  private active: { id: number; observedBytes: number } | null = null

  get isActive(): boolean {
    return this.active !== null
  }

  start(id: number, observedBytes: number): void {
    this.active = { id, observedBytes }
  }

  clear(): void {
    this.active = null
  }

  push(chunk: Buffer): CompletedOversizedResponse | null {
    if (this.active === null) {
      return null
    }
    const newline = chunk.indexOf(NEWLINE)
    if (newline === -1) {
      this.active.observedBytes += chunk.length
      return null
    }
    const { id, observedBytes } = this.active
    this.active = null
    const rest = chunk.subarray(newline + 1)
    return {
      id,
      observedBytes: observedBytes + newline,
      rest: rest.length > 0 ? rest : null
    }
  }

  finish(): CompletedOversizedResponse | null {
    if (this.active === null) {
      return null
    }
    const { id, observedBytes } = this.active
    this.active = null
    return { id, observedBytes, rest: null }
  }
}

export function buildOversizedResponseBuffer(
  id: number,
  observedBytes: number,
  maxLineBytes: number
): Buffer {
  return Buffer.from(formatOversizedJsonRpcResponse(id, observedBytes, maxLineBytes), 'utf8')
}
