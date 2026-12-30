import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'

export async function readProfileJson(
  filePath: string,
  maxBytes: number
): Promise<Record<string, unknown> | null> {
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.size > maxBytes) {
      return null
    }
    const flags = process.platform === 'win32' ? 0 : constants.O_NONBLOCK | constants.O_NOFOLLOW
    const handle = await open(filePath, constants.O_RDONLY | flags)
    try {
      const { buffer, stats } = await readNodeFileHandleWithinLimit(handle, maxBytes, {
        regularFileOnly: true
      })
      if (stats.dev !== info.dev || stats.ino !== info.ino) {
        return null
      }
      const parsed: unknown = parseJsonWithoutByteOrderMark(buffer.toString('utf8'))
      return isPlainRecord(parsed) ? parsed : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}
