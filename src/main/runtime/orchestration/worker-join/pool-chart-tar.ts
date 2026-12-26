import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const gzipAsync = promisify(gzip)

/** A gzipped ustar archive in memory: enough for a chart download, no extraction-side features. */

export type TarEntry = { path: string; mode: number; content: Buffer | null }

const BLOCK = 512
const NAME_MAX = 100

function writeText(header: Buffer, offset: number, length: number, value: string): void {
  header.write(value.slice(0, length), offset, length, 'utf-8')
}

function writeOctal(header: Buffer, offset: number, length: number, value: number): void {
  writeText(header, offset, length, `${value.toString(8).padStart(length - 1, '0')}\0`)
}

function headerOf(entry: TarEntry, mtime: number): Buffer {
  if (Buffer.byteLength(entry.path) >= NAME_MAX || entry.path.startsWith('/')) {
    throw new Error('Archive path is too long or absolute')
  }
  const header = Buffer.alloc(BLOCK)
  writeText(header, 0, NAME_MAX, entry.path)
  writeOctal(header, 100, 8, entry.mode)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, entry.content?.length ?? 0)
  writeOctal(header, 136, 12, mtime)
  header.fill(' ', 148, 156)
  writeText(header, 156, 1, entry.content ? '0' : '5')
  writeText(header, 257, 6, 'ustar\0')
  writeText(header, 263, 2, '00')
  let sum = 0
  for (const byte of header) {
    sum += byte
  }
  writeText(header, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `)
  return header
}

/** Entries in the given order; directories end in '/' and have no content. */
export async function gzipTar(
  entries: readonly TarEntry[],
  mtime = Math.floor(Date.now() / 1000)
): Promise<Buffer> {
  const parts: Buffer[] = []
  for (const entry of entries) {
    parts.push(headerOf(entry, mtime))
    if (entry.content) {
      parts.push(entry.content)
      const pad = (BLOCK - (entry.content.length % BLOCK)) % BLOCK
      parts.push(Buffer.alloc(pad))
    }
  }
  parts.push(Buffer.alloc(BLOCK * 2))
  return gzipAsync(Buffer.concat(parts))
}
