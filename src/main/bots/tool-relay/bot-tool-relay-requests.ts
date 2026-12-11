// How the relay reads an agent's request: one header, the bounded body, and a refusal's status.
import type { IncomingMessage } from 'node:http'

const MAX_BODY_BYTES = 16 * 1024 * 1024
const BODY_DEADLINE_MS = 10_000

export class RelayRefusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name]
  return Array.isArray(value) ? value.join(', ') : value
}

export function readBody(req: IncomingMessage): Promise<Buffer> {
  if (req.destroyed && !req.complete) {
    return Promise.reject(new Error('The request closed before completing.'))
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const finish = (cb: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      cb()
    }
    const timer = setTimeout(() => {
      finish(() => {
        req.destroy()
        reject(new RelayRefusal(408, 'The request took too long to arrive.'))
      })
    }, BODY_DEADLINE_MS)
    timer.unref?.()
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        finish(() => {
          req.removeAllListeners('data')
          req.resume()
          reject(new RelayRefusal(413, 'The request is too large.'))
        })
        return
      }
      chunks.push(chunk)
    })
    req.once('end', () => {
      finish(() => resolve(Buffer.concat(chunks)))
    })
    req.once('error', (error) => {
      finish(() => reject(error))
    })
    req.once('close', () => {
      if (!req.complete) {
        finish(() => reject(new Error('The request closed before completing.')))
      }
    })
  })
}
