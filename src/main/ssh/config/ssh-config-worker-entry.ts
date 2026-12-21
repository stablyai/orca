import { parentPort } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { loadUserSshConfigWithText } from './ssh-config-parser'

installWorkerSendLedger('orca-ssh-config')
parentPort?.on('message', ({ id }: { id: number }) => {
  parentPort?.postMessage({ id, config: loadUserSshConfigWithText() })
})
