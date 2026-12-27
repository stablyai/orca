import { createConnection } from 'node:net'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'

/** `absent` only on proof; anything the probe cannot settle is `unknown`. */
export type LocalSocketState = 'live' | 'absent' | 'unknown'

const CONNECT_TIMEOUT_MS = 1_000

// Connects, because a crashed server can leave its socket file behind.
export function probeLocalSocket(socketPath: string): Promise<LocalSocketState> {
  return new Promise((resolve) => {
    const socket = createConnection({ path: socketPath })
    const settle = (state: LocalSocketState): void => {
      socket.destroy()
      resolve(state)
    }
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => settle('unknown'))
    socket.once('connect', () => settle('live'))
    socket.once('error', (error) => {
      const code = errnoCodeOrUnknown(error)
      settle(code === 'ECONNREFUSED' || code === 'ENOENT' ? 'absent' : 'unknown')
    })
  })
}
