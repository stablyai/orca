import type { RemoteOwnedWorkerMail } from '../../../../../shared/orchestration/remote-owned-wire'
import {
  workerSettings,
  type WorkerSettings
} from '../../../../../shared/orchestration/workers/worker-settings'

type StampedReport = {
  workerSettings?: { configured?: unknown; requested?: unknown; runtime?: unknown } | null
} | null

/** The server stamps settings only on its own worker's report, so only such a report keeps them here. */
export function importedWorkerSettings(mail: RemoteOwnedWorkerMail): WorkerSettings | undefined {
  if (mail.message.type !== 'worker_done' || !mail.dispatchId || !mail.taskId) {
    return undefined
  }
  try {
    const payload: StampedReport = JSON.parse(mail.message.payload ?? '')
    const stamped = payload?.workerSettings
    // Reread field by field, as a local worker's start options are.
    return stamped
      ? workerSettings({
          launch: { effective: stamped.configured, requested: stamped.requested },
          runtime: stamped.runtime
        })
      : undefined
  } catch {
    return undefined
  }
}
