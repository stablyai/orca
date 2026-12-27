import { readProfileStateDomains } from '../documents/profile-state-domain-reader'
import { parentPort, workerData } from 'node:worker_threads'
import { writeProfileStateBackup } from './profile-state-backup-job'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

installWorkerSendLedger('orca-profile-state-backup')

if (!parentPort) {
  throw new Error('Profile state backup must run on a worker thread')
}
const port = parentPort
const request: unknown = workerData
if (
  !isPlainRecord(request) ||
  typeof request.databasePath !== 'string' ||
  typeof request.profileId !== 'string'
) {
  throw new Error('Invalid profile state backup request')
}

if (request.kind === 'read-bot-specialty') {
  if (
    typeof request.botId !== 'string' ||
    typeof request.hostId !== 'string' ||
    typeof request.createdAt !== 'number'
  ) {
    throw new Error('Invalid bot specialty query')
  }
  const result = readProfileStateDomains(request.databasePath, request.profileId, [
    'bots',
    'botsNewerAgents'
  ])
  let specialty: Record<string, unknown> | undefined
  if (result.kind === 'values') {
    for (const rows of result.values.values()) {
      if (!Array.isArray(rows)) {
        throw new Error('Invalid saved bots')
      }
      for (const row of rows) {
        if (isPlainRecord(row) && row.id === request.botId && row.hostId === request.hostId) {
          if (specialty || row.createdAt !== request.createdAt) {
            throw new Error('Ambiguous saved bot')
          }
          specialty = {
            sharedSpecialty: row.sharedSpecialty,
            sharedSpecialtyRevision: row.sharedSpecialtyRevision
          }
        }
      }
    }
  }
  port.postMessage({ ok: true, specialty })
  port.close()
} else {
  if (
    typeof request.targetPath !== 'string' ||
    (request.temporaryPath !== undefined && typeof request.temporaryPath !== 'string')
  ) {
    throw new Error('Invalid profile state backup request')
  }
  void writeProfileStateBackup({
    databasePath: request.databasePath,
    profileId: request.profileId,
    targetPath: request.targetPath,
    temporaryPath: request.temporaryPath
  })
    .then(
      () => port.postMessage({ ok: true }),
      (error: unknown) => port.postMessage({ ok: false, error: String(error) })
    )
    .finally(() => port.close())
}
