import { parentPort } from 'node:worker_threads'
import { errorMessage } from '#shared/errors/error-message'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import {
  localizeExtensionStrings,
  readBrowserExtensionManifest
} from './browser-extension-manifest'
import type { ManifestRequest, ManifestResponse } from './browser-extension-manifest-client'

installWorkerSendLedger('orca-browser-extension-manifest')
if (!parentPort) {
  throw new Error('Extension manifest worker requires a parent port.')
}
const port = parentPort

port.on('message', async ({ id, directory, commands }: ManifestRequest) => {
  let response: ManifestResponse
  try {
    if (commands) {
      const result = await localizeExtensionStrings(
        directory,
        commands.locale,
        commands.descriptions
      )
      port.postMessage({ id, result } satisfies ManifestResponse)
      return
    }
    let sentManifest = false
    const summary = await readBrowserExtensionManifest(directory, (raw) => {
      port.postMessage({ id, raw } satisfies ManifestResponse)
      sentManifest = true
    })
    response = sentManifest ? { id, name: summary.name } : { id, result: summary }
  } catch (error) {
    response = { id, error: errorMessage(error) }
  }
  port.postMessage(response)
})
