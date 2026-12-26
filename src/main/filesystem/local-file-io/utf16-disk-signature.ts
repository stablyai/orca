import { setImmediate } from 'node:timers/promises'
import { DiskBaselineSignatureBuilder } from '../../../shared/file-write/disk-baseline-signature'
import { hasUtf16ByteOrderMark } from '../../../shared/text/byte-order-mark'

const SLICE_BYTES = 1024 * 1024

/** Yields between slices so a large file cannot monopolize the main loop. */
async function* decodeUtf16Slices(buffer: Buffer): AsyncGenerator<string> {
  // Stream mode carries an odd byte or a surrogate pair split across slices into the next decode.
  const decoder = new TextDecoder(buffer[0] === 0xff ? 'utf-16le' : 'utf-16be')
  for (let offset = 0; offset < buffer.length; offset += SLICE_BYTES) {
    yield decoder.decode(buffer.subarray(offset, offset + SLICE_BYTES), { stream: true })
    await setImmediate()
  }
  yield decoder.decode()
}

/** The text an editor tab shows for BOM-marked UTF-16, and its disk baseline. Undefined when the
 *  bytes are not UTF-16 text. */
export async function readUtf16Text(
  buffer: Buffer
): Promise<{ content: string; diskSignature: string } | undefined> {
  if (!hasUtf16ByteOrderMark(buffer)) {
    return undefined
  }
  const signature = new DiskBaselineSignatureBuilder()
  let content = ''
  for await (const text of decodeUtf16Slices(buffer)) {
    signature.update(text)
    content += text
  }
  return { content, diskSignature: signature.digest() }
}

/** Signature of that text alone, so a save check never holds a second copy of the file. */
export async function diskSignatureOfUtf16Text(buffer: Buffer): Promise<string | undefined> {
  if (!hasUtf16ByteOrderMark(buffer)) {
    return undefined
  }
  const signature = new DiskBaselineSignatureBuilder()
  for await (const text of decodeUtf16Slices(buffer)) {
    signature.update(text)
  }
  return signature.digest()
}
