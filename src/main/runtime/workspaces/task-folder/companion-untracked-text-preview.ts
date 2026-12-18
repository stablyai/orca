import { constants, type Stats } from 'node:fs'
import fs from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFilePrefix
} from '../../../filesystem/local-file-io/local-regular-file-read'

/** The file's first `maxBytes` as text, or null when that prefix looks binary. */
export async function readUntrackedTextPreview(
  filePath: string,
  maxBytes: number,
  truncated: boolean,
  expected?: Pick<Stats, 'dev' | 'ino'>
): Promise<string | null> {
  const fh = await fs.open(filePath, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await fh.stat()
    if (
      !actual.isFile() ||
      (expected && (actual.dev !== expected.dev || actual.ino !== expected.ino))
    ) {
      return null
    }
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
