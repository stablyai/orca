import type { IncomingMessage } from 'node:http'

const MAX_REQUEST_BYTES = 64 * 1024 * 1024
/** A model call's body arrives well within this even on a slow tailnet link. */
const BODY_DEADLINE_MS = 2 * 60_000

/** A model call's whole body; 'too_large', or 'incomplete' when the agent went away or stalled. */
export function readBody(req: IncomingMessage): Promise<Buffer | 'too_large' | 'incomplete'> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const deadline = setTimeout(() => {
      resolve('incomplete')
      req.destroy()
    }, BODY_DEADLINE_MS)
    deadline.unref()
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_REQUEST_BYTES) {
        resolve('too_large')
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    // An agent that went away while sending gets nothing sent on its behalf.
    req.on('close', () => {
      clearTimeout(deadline)
      if (!req.complete) {
        resolve('incomplete')
      }
    })
    req.on('error', reject)
  })
}
