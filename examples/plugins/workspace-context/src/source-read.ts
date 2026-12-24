import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

export async function readSourceBytes(target: string, limit: number) {
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK
  )
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile() || info.size > limit) {
      return null
    }
    const buffer = Buffer.alloc(limit + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size)
      if (!bytesRead) {
        break
      }
      size += bytesRead
    }
    return size > limit ? null : { data: buffer.subarray(0, size), info }
  } finally {
    await handle.close()
  }
}
