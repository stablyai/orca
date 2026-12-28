import { parentPort } from 'node:worker_threads'
import { errorMessage } from '#shared/errors/error-message'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { readBrowserExtensionManifest } from './browser-extension-manifest'
import type { ManifestRequest, ManifestResponse } from './browser-extension-manifest-client'

installWorkerSendLedger('orca-browser-extension-manifest')
if (!parentPort) {
  throw new Error('Extension manifest worker requires a parent port.')
}
const port = parentPort

port.on('message', async ({ id, directory }: ManifestRequest) => {
  let response: ManifestResponse
  try {
    response = { id, summary: await readBrowserExtensionManifest(directory) }
  } catch (error) {
    response = { id, error: errorMessage(error) }
  }
  port.postMessage(response)
})
