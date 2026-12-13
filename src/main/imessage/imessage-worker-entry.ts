import { parentPort, workerData } from 'node:worker_threads'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { connect, scan } from './chat-db-reader'
import { retryRead } from './imessage-retry'
import { disconnect, openIMessageState, type SelfChat } from './imessage-state'
import type { IMessageConnection } from '../../shared/connector-imessage-contract'

type Request =
  | { kind: 'connect'; target: SelfChat }
  | { kind: 'scan'; target: SelfChat; connection: IMessageConnection }
  | { kind: 'disconnect'; target: SelfChat; connection: IMessageConnection }
  | { kind: 'stop' }

const port = parentPort
const userData: unknown = workerData?.userData
if (!port || typeof userData !== 'string') {
  throw new Error('IMESSAGE_INVALID_WORKER')
}

try {
  const state = retryRead(() => openIMessageState(userData))
  port.once('close', () => state.close())
  port.on('message', (command: Request) => {
    try {
      if (command.kind === 'stop') {
        port.close()
        return
      }
      const path = join(homedir(), 'Library', 'Messages', 'chat.db')
      if (command.kind === 'connect') {
        port.postMessage({
          connection: retryRead(() => connect(state, path, command.target, Date.now()))
        })
      } else if (command.kind === 'disconnect') {
        disconnect(state, command.connection, command.target)
        port.postMessage({ disconnected: true })
      } else if (command.kind === 'scan') {
        port.postMessage(
          retryRead(() => {
            const keys: string[] = []
            const result = scan({ ...command, state, path }, Date.now(), (row) => {
              keys.push(row.key)
            })
            return { ...result, keys }
          })
        )
      }
    } catch (error) {
      port.postMessage({
        error: error instanceof Error && error.message === 'IMESSAGE_BUSY' ? 'busy' : 'unavailable'
      })
    }
  })
  port.postMessage({ ready: true })
} catch {
  port.postMessage({ ready: false })
  port.close()
}
