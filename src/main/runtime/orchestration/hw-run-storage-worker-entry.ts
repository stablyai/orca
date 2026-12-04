import { parentPort, workerData } from 'node:worker_threads'
import Database from '../../sqlite/sync-database'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { readHwRunProjectState } from './hw-run-file-policy'
import { createHwRunJobJournal } from './hw-run-job-journal'
import type {
  HwRunStoragePaths,
  HwRunStorageRequest,
  HwRunStorageResponse,
  HwRunStorageValue,
  HwRunStorageOperation
} from './hw-run-storage-protocol'

installWorkerSendLedger('orca-hw-run-storage')

if (!parentPort) {
  throw new Error('HW-run storage needs a parent port.')
}
const port = parentPort
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the HW-run storage client supplies the workerData.
const { policyPath, journalPath } = workerData as HwRunStoragePaths
const journal = createHwRunJobJournal(new Database(journalPath, { timeout: 5000 }))

function handle(request: HwRunStorageRequest): HwRunStorageValue<HwRunStorageOperation> {
  switch (request.op) {
    case 'open':
      return
    case 'projectState':
      return readHwRunProjectState(policyPath, ...request.args)
    case 'claim':
      return journal.claim(...request.args)
    case 'bind':
      return journal.bind(...request.args)
    case 'ownedJob':
      return journal.ownedJob(...request.args)
    case 'recipientKey':
      return journal.recipientKey(...request.args)
    case 'bindRecipient':
      return journal.bindRecipient(...request.args)
  }
}

port.on('message', (request: HwRunStorageRequest) => {
  let response: HwRunStorageResponse
  try {
    response = { id: request.id, ok: true, value: handle(request) }
  } catch (error) {
    response = { id: request.id, ok: false, error: String(error) }
  }
  port.postMessage(response)
})
