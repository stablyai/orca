import { isDispatchAssignee } from '../../db/dispatch-context/dispatch-lookup'
import {
  workerSelection,
  type WorkerRuntime
} from '../../../../../shared/orchestration/workers/worker-settings'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { queueWorkerObservation } from '../../db/worker-dispatch/worker-dispatch-outcome'
import { workerDockSourceOfSession } from '../../dock/worker-dock-source'
import {
  structuredWorkerIdentities,
  type StructuredWorkerIdentity
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { logWorkerLaunchObservationFailure } from './worker-launch-observation'

const lastObservation = new WeakMap<
  StructuredWorkerIdentity,
  { db: OrchestrationDb; dispatchId: string; runtime?: WorkerRuntime }
>()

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
        const selection = workerSelection(executed)
        const runtime: WorkerRuntime | undefined = selection && { source: 'admitted', ...selection }
        const last = lastObservation.get(identity)
        if (
          last?.db === db &&
          last.dispatchId === dispatchId &&
          last.runtime?.model === runtime?.model &&
          last.runtime?.effort === runtime?.effort &&
          last.runtime?.serviceTier === runtime?.serviceTier
        ) {
          return
        }
        if (
          structuredWorkerIdentities.getBySessionId(root) !== identity ||
          owner() !== dispatchId
        ) {
          return
        }
        lastObservation.set(identity, { db, dispatchId, runtime })
        queueWorkerObservation(db, dispatchId, {
          failed: () => lastObservation.delete(identity),
          merge: (json) => {
            let options: unknown
            try {
              options = JSON.parse(json)
            } catch {
              return json
            }
            if (!options || typeof options !== 'object' || Array.isArray(options)) {
              return json
            }
            return JSON.stringify({ ...options, runtime })
          }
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
