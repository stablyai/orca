import { open, readFile } from 'node:fs/promises'

const SPILL_READ_ATTEMPTS = 3

/** Read a complete spill straight into the line buffer. Broken appends still need the in-memory pieces. */
export async function readProviderRelaySpill(
  path: string,
  prefixBytes: number,
  tail: Buffer | null
): Promise<Buffer | null> {
  for (let attempt = 0; attempt < SPILL_READ_ATTEMPTS; attempt++) {
    try {
      return tail === null ? await readFile(path) : await readWithTail(path, prefixBytes, tail)
    } catch {}
  }
  return null
}

// Keep a failed attempt's allocation out of any subsequent wait for the disk.
async function readWithTail(
  path: string,
  prefixBytes: number,
  tail: Buffer
): Promise<Buffer | null> {
  const file = await open(path, 'r')
  try {
    if ((await file.stat()).size < prefixBytes) {
      return null
    }
    const line = Buffer.allocUnsafe(prefixBytes + tail.length)
    let offset = 0
    while (offset < prefixBytes) {
      // Match readFile's chunk size so other disk work can interleave.
      const length = Math.min(512 * 1024, prefixBytes - offset)
      const { bytesRead } = await file.read(line, offset, length, offset)
      if (bytesRead === 0) {
        return null
      }
      offset += bytesRead
    }
    tail.copy(line, prefixBytes)
    return line
  } finally {
    await file.close()
  }
}
