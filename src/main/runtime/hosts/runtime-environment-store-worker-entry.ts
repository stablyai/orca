import { parentPort } from 'node:worker_threads'
import { setSecurePathHardeningReporter } from '../../../shared/secure-storage/secure-path-hardening-report'
import { setEnvironmentStoreWarningSink } from '../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { runEnvironmentStoreBatch } from '../../../shared/remote-runtime/host-store/runtime-environment-store-batch'
import type { EnvironmentStoreRequest } from '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-protocol'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { executeEphemeralVmRuntimeMutation } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-command'

installWorkerSendLedger('orca-environment-store')

if (!parentPort) {
  throw new Error('Environment store worker requires a parent')
}
const port = parentPort
setSecurePathHardeningReporter((entry) => port.postMessage({ kind: 'hardening', entry }))
setEnvironmentStoreWarningSink((message) => port.postMessage({ kind: 'warning', message }))
port.on('message', (request: EnvironmentStoreRequest) => {
  port.postMessage(runEnvironmentStoreBatch(request, executeEphemeralVmRuntimeMutation))
})
