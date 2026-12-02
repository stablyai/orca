import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

export async function fileSha256(path: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path, { signal })) {
      hash.update(chunk)
    }
    return hash.digest('hex')
  } catch {
    return null
  }
}
