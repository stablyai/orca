import { StringDecoder } from 'node:string_decoder'
import { setImmediate } from 'node:timers/promises'
import {
  DiskBaselineSignatureBuilder,
  getDiskBaselineSignature
} from '../../../shared/file-write/disk-baseline-signature'

const HASH_SLICE_BYTES = 1024 * 1024

/** Yield between hash slices so large files cannot monopolize the main loop. */
export async function diskSignatureOfUtf8(buffer: Buffer): Promise<string> {
  if (buffer.length <= HASH_SLICE_BYTES) {
    return getDiskBaselineSignature(buffer.toString('utf8'))
  }
  const decoder = new StringDecoder('utf8')
  const signature = new DiskBaselineSignatureBuilder()
  for (let offset = 0; offset < buffer.length; offset += HASH_SLICE_BYTES) {
    signature.update(decoder.write(buffer.subarray(offset, offset + HASH_SLICE_BYTES)))
    await setImmediate()
  }
  return signature.update(decoder.end()).digest()
}
