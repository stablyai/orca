import { probeMessages } from './imessage-probe'
import { parentPort, workerData } from 'node:worker_threads'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { sendSelfChat } from './messages-sender'
import { sendSelfChatFile, sweepStaleOutboundFiles } from './imessage-outbound-files'
import { retryRead } from './imessage-retry'
import { openIMessageState } from './imessage-state'
import { lockLogin, workerCommands } from './imessage-worker'
import type { Probe, Command } from './imessage-transport'
import { installWorkerSendLedger } from '../worker-threads/worker-send-ledger'

const port = parentPort
const userData: unknown = workerData?.userData
if (!port || typeof userData !== 'string') {
  throw new Error('IMESSAGE_INVALID_WORKER')
}

installWorkerSendLedger('orca-imessage')
function start(directory: string) {
  const home = userInfo().homedir
  const lock = lockLogin(directory, home)
  port!.once('close', () => lock.close())
  const state = retryRead(() => openIMessageState(directory))
  port!.once('close', () => state.close())
  void sweepStaleOutboundFiles().catch(() => {})
  const chatDb = join(home, 'Library', 'Messages', 'chat.db')
  return workerCommands(state, chatDb, sendSelfChat, Date.now, { send: sendSelfChatFile })
}
let run: ReturnType<typeof start> | undefined
port.on('message', async ({ id, command }: { id: number; command: Command | Probe }) => {
  try {
    if (command.kind === 'probe') {
      const path = join(userInfo().homedir, 'Library', 'Messages', 'chat.db')
      port.postMessage({ id, evidence: retryRead(() => probeMessages(path, command)) })
      return
    }
    run ??= start(userData)
    port.postMessage({ id, ...(await run(command)) })
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    port.postMessage({
      id,
      error:
        code === 'IMESSAGE_PAUSED'
          ? 'paused'
          : code === 'IMESSAGE_BUSY' || code === 'IMESSAGE_DATABASE_CHANGED'
            ? 'busy'
            : code === 'IMESSAGE_LOCKED'
              ? 'locked'
              : 'unavailable'
    })
  }
})
