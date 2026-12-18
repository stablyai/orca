import { countTrailingIncompleteUtf8Bytes } from '../../../shared/text/utf8-byte-limits'

/**
 * Splits UTF-8 chunks without corrupting multibyte code points across frame boundaries,
 * while exposing exact trailing carry bytes for lossless daemon handover.
 */
export class Utf8CarryDecoder {
  private carry: Buffer

  constructor(initialCarry?: Buffer) {
    this.carry =
      initialCarry && initialCarry.length > 0 ? Buffer.from(initialCarry) : Buffer.alloc(0)
  }

  write(chunk: Buffer): string {
    if (chunk.length === 0) {
      return ''
    }
    const buf = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk
    const trailingIncomplete = countTrailingIncompleteUtf8Bytes(buf)
    const splitAt = buf.length - trailingIncomplete
    this.carry = trailingIncomplete > 0 ? Buffer.from(buf.subarray(splitAt)) : Buffer.alloc(0)
    return splitAt > 0 ? buf.subarray(0, splitAt).toString('utf8') : ''
  }

  end(): string {
    if (this.carry.length === 0) {
      return ''
    }
    const tail = this.carry.toString('utf8')
    this.carry = Buffer.alloc(0)
    return tail
  }

  peekCarry(): Buffer {
    return this.carry.length > 0 ? Buffer.from(this.carry) : Buffer.alloc(0)
  }
}
