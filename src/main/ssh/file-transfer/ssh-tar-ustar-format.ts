/** Minimal POSIX ustar + PAX extended-header encoder for streaming directory tar archives. */

export const TAR_BLOCK_BYTES = 512
export const ZERO_EOF_BLOCKS = Buffer.alloc(TAR_BLOCK_BYTES * 2)
const MAX_OCTAL_SIZE = 0o77777777777 // 8 GiB - 1

/** Remote tar/gzip is absent before any bytes were written; caller may fall back to SFTP. */
export class TarExecUnavailableError extends Error {
  readonly scope: 'local' | 'remote'
  constructor(message: string, options?: { cause?: unknown; scope?: 'local' | 'remote' }) {
    super(message, options)
    this.name = 'TarExecUnavailableError'
    this.scope = options?.scope ?? 'remote'
  }
}

export function encodeTarEntryHeaders(
  relPath: string,
  size: number,
  mode: number,
  mtimeMs: number,
  typeFlag: '0' | '5'
): Buffer[] {
  const blocks: Buffer[] = []
  const split = splitUstarPath(relPath)
  const needsPax = split === null || size > MAX_OCTAL_SIZE
  if (needsPax) {
    const paxRecords: string[] = [formatPaxRecord('path', relPath)]
    if (size > MAX_OCTAL_SIZE) {
      paxRecords.push(formatPaxRecord('size', String(size)))
    }
    const paxPayload = Buffer.from(paxRecords.join(''), 'utf8')
    blocks.push(buildUstarHeader('pax-header', '', paxPayload.length, 0o644, 0, 'x'))
    blocks.push(paxPayload)
    const pad = paxPayload.length % TAR_BLOCK_BYTES
    if (pad !== 0) {
      blocks.push(Buffer.alloc(TAR_BLOCK_BYTES - pad))
    }
  }
  const fallbackName = relPath.replace(/[^\x20-\x7e]/gu, '_').slice(-100) || 'entry'
  blocks.push(
    buildUstarHeader(
      split ? split.name : fallbackName,
      split ? split.prefix : '',
      size > MAX_OCTAL_SIZE ? 0 : size,
      mode,
      Math.max(0, Math.floor(mtimeMs / 1000)),
      typeFlag
    )
  )
  return blocks
}

function splitUstarPath(relPath: string): { prefix: string; name: string } | null {
  // Require pure printable ASCII for plain ustar; non-ASCII uses a UTF-8 PAX header.
  if (!/^[\x20-\x7e]+$/u.test(relPath)) {
    return null
  }
  if (relPath.length <= 100) {
    return { prefix: '', name: relPath }
  }
  // Ignore a directory's trailing slash so ustar `name` is never empty.
  const searchFrom = Math.min(155, relPath.endsWith('/') ? relPath.length - 2 : relPath.length - 1)
  const slash = relPath.lastIndexOf('/', searchFrom)
  if (slash <= 0 || slash >= relPath.length - 1 || relPath.length - slash - 1 > 100) {
    return null
  }
  return { prefix: relPath.slice(0, slash), name: relPath.slice(slash + 1) }
}

function formatPaxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`
  const bodyBytes = Buffer.byteLength(body, 'utf8')
  let total = bodyBytes + 1
  while (String(total).length + bodyBytes !== total) {
    total = String(total).length + bodyBytes
  }
  return `${total}${body}`
}

function buildUstarHeader(
  name: string,
  prefix: string,
  size: number,
  mode: number,
  mtimeSeconds: number,
  typeFlag: '0' | '5' | 'x'
): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_BYTES)
  header.write(name, 0, 100, 'ascii')
  writeOctal(header, 100, 8, mode)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, mtimeSeconds)
  header.fill(0x20, 148, 156)
  header[156] = typeFlag.charCodeAt(0)
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  if (prefix) {
    header.write(prefix, 345, 155, 'ascii')
  }
  let checksum = 0
  for (let i = 0; i < TAR_BLOCK_BYTES; i++) {
    checksum += header[i]
  }
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

/** Build a minimal tar archive containing one PAX-renamed empty entry to verify remote tar PAX support. */
export function buildPaxProbeTarArchive(paxName: string): Buffer {
  const paxPayload = Buffer.from(formatPaxRecord('path', paxName), 'utf8')
  const pad = paxPayload.length % TAR_BLOCK_BYTES
  const paxPad = pad === 0 ? Buffer.alloc(0) : Buffer.alloc(TAR_BLOCK_BYTES - pad)
  return Buffer.concat([
    buildUstarHeader('pax-header', '', paxPayload.length, 0o644, 0, 'x'),
    paxPayload,
    paxPad,
    buildUstarHeader('pax-fallback', '', 0, 0o644, 0, '0'),
    ZERO_EOF_BLOCKS
  ])
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const digits = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(length - 1, '0')
  buf.write(`${digits.slice(-(length - 1))}\0`, offset, length, 'ascii')
}
