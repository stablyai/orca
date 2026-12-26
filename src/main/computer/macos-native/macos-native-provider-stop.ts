import net from 'node:net'

const STOP_TIMEOUT_MS = 2_000

/**
 * Tells the helper to stop a batch over a second connection: the helper reads one request at a time
 * per connection, and the first one is busy with the batch.
 */
export function sendMacOSProviderStop(
  socketPath: string,
  token: string | null,
  runId: string | undefined
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath)
    let buffer = ''
    let settled = false
    const finish = (cancelled: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(cancelled)
    }
    const timer = setTimeout(() => finish(false), STOP_TIMEOUT_MS)
    socket.setEncoding('utf8')
    socket.once('error', () => finish(false))
    socket.once('close', () => finish(false))
    socket.once('connect', () => {
      socket.write(
        `${JSON.stringify({ id: 1, method: 'cancelRun', params: runId ? { runId } : {}, token })}\n`
      )
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline === -1) {
        return
      }
      try {
        finish(saysCancelled(JSON.parse(buffer.slice(0, newline))))
      } catch {
        finish(false)
      }
    })
  })
}

function saysCancelled(reply: unknown): boolean {
  if (typeof reply !== 'object' || reply === null || !('ok' in reply) || reply.ok !== true) {
    return false
  }
  const result = 'result' in reply ? reply.result : null
  return (
    typeof result === 'object' &&
    result !== null &&
    'cancelled' in result &&
    result.cancelled === true
  )
}
