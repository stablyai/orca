import { countTrailingIncompleteUtf8Bytes } from '#shared/text/utf8-byte-limits'

const EMPTY_BUFFER = Buffer.alloc(0)

/**
 * Splits UTF-8 chunks without corrupting multibyte code points across frame boundaries,
 * while exposing exact trailing carry bytes for lossless daemon handover.
 */
export class Utf8CarryDecoder {
  private carry: Buffer

  constructor(initialCarry?: Buffer) {
    this.carry = initialCarry && initialCarry.length > 0 ? Buffer.from(initialCarry) : EMPTY_BUFFER
  }

  write(chunk: Buffer): string {
    if (chunk.length === 0) {
      return ''
    }
    const hasCarry = this.carry.length > 0
    const buf = hasCarry ? Buffer.concat([this.carry, chunk]) : chunk
    const trailingIncomplete = countTrailingIncompleteUtf8Bytes(buf)
    if (trailingIncomplete === 0) {
      if (hasCarry) {
        this.carry = EMPTY_BUFFER
      }
      return buf.toString('utf8')
    }
    const splitAt = buf.length - trailingIncomplete
    this.carry = Buffer.from(buf.subarray(splitAt))
    return splitAt > 0 ? buf.toString('utf8', 0, splitAt) : ''
  }

  end(): string {
    if (this.carry.length === 0) {
      return ''
    }
    const tail = this.carry.toString('utf8')
    this.carry = EMPTY_BUFFER
    return tail
  }

  peekCarry(): Buffer {
    return this.carry.length > 0 ? Buffer.from(this.carry) : EMPTY_BUFFER
  }
}
