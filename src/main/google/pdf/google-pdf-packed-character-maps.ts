import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliDecompress } from 'node:zlib'

// Equals ORCAD_PDF_CHARACTER_MAPS_FILENAME, written by orcad-pdf-character-maps.mjs.
const PACK_FILENAME = 'google-pdf-character-maps.br'

let unpacked: Promise<Map<string, Uint8Array>> | null = null

async function unpackCharacterMaps(): Promise<Map<string, Uint8Array>> {
  const pack = await promisify(brotliDecompress)(await readFile(join(__dirname, PACK_FILENAME)))
  let offset = pack.indexOf('\n') + 1
  const index: [name: string, byteLength: number][] = JSON.parse(pack.toString('utf8', 0, offset))
  return new Map(
    index.map(([name, byteLength]) => {
      const start = offset
      offset += byteLength
      return [name, pack.subarray(start, offset)]
    })
  )
}

/** pdf.js asks this for a character map; a server ships them all in one file beside this worker. */
export class PackedCharacterMapFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const bytes =
      kind === 'cMapUrl' ? (await (unpacked ??= unpackCharacterMaps())).get(filename) : undefined
    if (!bytes) {
      throw new Error(`No packed PDF data for ${filename}`)
    }
    // A copy, since pdf.js would otherwise clone the whole pack behind this view.
    return new Uint8Array(bytes)
  }
}
