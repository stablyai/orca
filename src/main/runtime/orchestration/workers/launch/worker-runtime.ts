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
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  WorkerTokenUsage,
  type WorkerTokenBinding
} from '../../../../native-chat/agent-session-wire/observations/worker-token-usage'

const meters = new WeakMap<
  StructuredWorkerIdentity,
  { db: OrchestrationDb; dispatchId: string; binding: WorkerTokenBinding; meter: WorkerTokenUsage }
>()

export function observedWorkerTokens(
  db: OrchestrationDb,
  identity: StructuredWorkerIdentity,
  dispatchId: string
) {
  const observed = meters.get(identity)
  return observed?.db === db && observed.dispatchId === dispatchId
    ? observed.meter.snapshot()
    : undefined
}

const lastObservation = new WeakMap<
  StructuredWorkerIdentity,
  { db: OrchestrationDb; dispatchId: string; runtime?: WorkerRuntime }
>()

export function bindWorkerRuntime(
  sessionId: string,
  existingDb: () => OrchestrationDb | null,
  binding?: WorkerTokenBinding
) {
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
      const previous = meters.get(identity)
      if (previous) {
        previous.binding.current = undefined
        meters.delete(identity)
      }
      return
    }
    const stream = binding ?? getStructuredAgentSessionHost()?.workerTokenBinding(sessionId)
    if (stream) {
      const prior = meters.get(identity)
      const same = prior?.db === db && prior.dispatchId === dispatchId
      const meter = same ? prior.meter : new WorkerTokenUsage()
      if (prior && prior.binding !== stream) {
        prior.binding.current = undefined
        meter.newStream()
      }
      stream.current = meter
      meters.set(identity, { db, dispatchId, binding: stream, meter })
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
          last.runtime?.effort === runtime?.effort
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
