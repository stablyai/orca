import { parentPort, workerData } from 'node:worker_threads'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { attemptReply, readSelfChat } from './selfchat-engine'
import { sendSelfChat } from './messages-sender'
import { connect } from './chat-db-reader'
import { retryRead } from './imessage-retry'
import { disconnect, openIMessageState, type SelfChat } from './imessage-state'
import type { IMessageConnection } from '../../shared/connector-imessage-contract'

type Request =
  | { kind: 'connect'; target: SelfChat }
  | { kind: 'scan'; armOnceTag?: string; target: SelfChat; connection: IMessageConnection }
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
        const reader = { ...command, state, path }
        const { requests, ...result } = retryRead(() => readSelfChat(reader, Date.now(), '[Scout]'))
        const keys = requests.map((row) => row.key)
        const tag = command.armOnceTag
        const trigger =
          tag &&
          /^QA-[A-Za-z0-9_-]{4,32}$/.test(tag) &&
          requests.length === 1 &&
          requests[0].text === tag
            ? requests[0]
            : null
        if (trigger) {
          const reply = { request: trigger.key, id: trigger.key, text: `[Scout] QA reply ${tag}` }
          void attemptReply(reader, reply, sendSelfChat, Date.now(), 1).then(
            (outcome) => port.postMessage({ ...result, keys, outcome }),
            () => port.postMessage({ error: 'unavailable' })
          )
        } else {
          port.postMessage({ ...result, keys })
        }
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
