import fs from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import { readLocalFilePrefix } from '../../../filesystem/local-file-io/local-regular-file-read'

/** The file's first `maxBytes` as text, or null when that prefix looks binary. */
export async function readUntrackedTextPreview(
  filePath: string,
  maxBytes: number,
  truncated: boolean
): Promise<string | null> {
  const fh = await fs.open(filePath, 'r')
  try {
    const prefix = await readLocalFilePrefix(fh, maxBytes)
    if (isBinaryBuffer(prefix)) {
      return null
    }
    // A cap cut can split a character, so StringDecoder holds that partial back; an uncut file decodes as is.
    return truncated ? new StringDecoder('utf8').write(prefix) : prefix.toString('utf8')
  } finally {
    await fh.close()
  }
}
