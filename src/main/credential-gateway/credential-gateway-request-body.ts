import type { IncomingMessage } from 'node:http'

const MAX_REQUEST_BYTES = 64 * 1024 * 1024

/** A model call's whole body; null when it is too large or the agent went away while sending. */
export function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_REQUEST_BYTES) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    // An agent that went away while sending gets nothing sent on its behalf.
    req.on('close', () => {
      if (!req.complete) {
        resolve(null)
      }
    })
    req.on('error', reject)
  })
}
