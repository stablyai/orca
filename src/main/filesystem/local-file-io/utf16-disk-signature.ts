import { setImmediate } from 'node:timers/promises'
import { DiskBaselineSignatureBuilder } from '../../../shared/file-write/disk-baseline-signature'
import { hasUtf16ByteOrderMark } from '../../../shared/text/byte-order-mark'

const HASH_SLICE_BYTES = 1024 * 1024

/** Signature of the text an editor tab read from BOM-marked UTF-16, hashed in slices so a large
 *  file cannot monopolize the main loop. Undefined when the bytes are not UTF-16 text. */
export async function diskSignatureOfUtf16Text(buffer: Buffer): Promise<string | undefined> {
  if (!hasUtf16ByteOrderMark(buffer)) {
    return undefined
  }
  // Stream mode carries an odd byte or a surrogate pair split across slices into the next decode.
  const decoder = new TextDecoder(buffer[0] === 0xff ? 'utf-16le' : 'utf-16be')
  const signature = new DiskBaselineSignatureBuilder()
  for (let offset = 0; offset < buffer.length; offset += HASH_SLICE_BYTES) {
    signature.update(
      decoder.decode(buffer.subarray(offset, offset + HASH_SLICE_BYTES), { stream: true })
    )
    await setImmediate()
  }
  return signature.update(decoder.decode()).digest()
}
