import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { finished } from 'node:stream/promises'

export async function verifySpeechModelFile(
  filePath: string,
  expectedSha256: string,
  signal: AbortSignal
): Promise<void> {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath, { signal })
  stream.on('data', (chunk: string | Buffer) => {
    hash.update(chunk)
  })
  // Windows can refuse a directory swap until the verified file's descriptor closes.
  await finished(stream, { cleanup: true })
  if (hash.digest('hex') !== expectedSha256.toLowerCase()) {
    throw new Error('Downloaded model file failed integrity verification')
  }
}
