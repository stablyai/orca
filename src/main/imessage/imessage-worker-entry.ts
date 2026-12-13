import { parentPort, workerData } from 'node:worker_threads'
import { openIMessageState } from './imessage-state'

const port = parentPort
const userData: unknown = workerData?.userData
if (!port || typeof userData !== 'string') {
  throw new Error('IMESSAGE_INVALID_WORKER')
}

try {
  const state = openIMessageState(userData)
  port.once('close', () => state.close())
  port.on('message', (command: unknown) => {
    if (command === 'stop') {
      port.close()
    }
  })
  port.postMessage({ ready: true })
} catch {
  port.postMessage({ ready: false })
  port.close()
}
