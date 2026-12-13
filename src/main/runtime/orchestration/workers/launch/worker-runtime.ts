import { isDispatchAssignee } from '../../db/dispatch-context/dispatch-lookup'
import {
  workerSelection,
  type WorkerRuntime
} from '../../../../../shared/orchestration/workers/worker-settings'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { updateWorkerObservation } from '../../db/worker-dispatch/worker-dispatch-outcome'
import { workerDockSourceOfSession } from '../../dock/worker-dock-source'
import { structuredWorkerIdentities } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { logWorkerLaunchObservationFailure } from './worker-launch-observation'

export function bindWorkerRuntime(sessionId: string, existingDb: () => OrchestrationDb | null) {
  try {
    const root = workerDockSourceOfSession(sessionId)
    const identity = structuredWorkerIdentities.getBySessionId(root)
    if (!identity) {
      return
    }
    const db = existingDb()
    if (!db) {
      return
    }
    const owner = () => {
      const owners = db.getActiveDispatchMailboxOwners(identity.handle, identity.paneKey)
      return owners.length === 1 && isDispatchAssignee(owners[0], identity.handle, identity.paneKey)
        ? owners[0].id
        : undefined
    }
    const dispatchId = owner()
    if (!dispatchId) {
      return
    }
    return (executed?: Readonly<Record<string, string>>) => {
      try {
        if (
          structuredWorkerIdentities.getBySessionId(root) !== identity ||
          owner() !== dispatchId
        ) {
          return
        }
        const selection = workerSelection(executed)
        const runtime: WorkerRuntime | undefined = selection && { source: 'admitted', ...selection }
        updateWorkerObservation(db, dispatchId, (json) => {
          const options: unknown = JSON.parse(json)
          if (!options || typeof options !== 'object' || Array.isArray(options)) {
            return json
          }
          return JSON.stringify({ ...options, runtime })
        })
      } catch (error) {
        logWorkerLaunchObservationFailure(error)
      }
    }
  } catch (error) {
    logWorkerLaunchObservationFailure(error)
    return undefined
  }
}
