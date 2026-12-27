import { cleanupGate, cleanupTarget } from '../../../workspaces/removal/cleanup-gate'
import { scopedCrewChange, type CrewInvalidation } from './crew-changes'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { MessageRow } from '../db/orchestration-records'
import {
  collectDispatchWrites,
  createdDispatchParties,
  dispatchMutations,
  dispatchOf,
  noticedMutations,
  progressMutations,
  runCoordinatorParties,
  trafficMutations,
  type CrewMutation
} from './crew-mutation-scopes'

type MailboxScope = (input: unknown, result: unknown) => string[] | undefined

const idOf = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string'
    ? value.id
    : undefined
const createdRun: MailboxScope = (_input, result) => {
  const id = idOf(result)
  return id ? [`run:${id}`] : undefined
}
const createdDispatch: MailboxScope = (_input, result) => {
  const id = idOf(result)
  return id ? [`dispatch:${id}`] : undefined
}
const namedDispatch: MailboxScope = (id) =>
  typeof id === 'string' ? [`dispatch:${id}`] : undefined

/** The mailboxes whose owner a mutation can change, named by the mutation itself; progress records
 *  touch none. Mutations without an entry leave their scope unknown, which consumers treat as all. */
const mailboxScopes: Partial<Record<CrewMutation, MailboxScope>> = {
  createRun: createdRun,
  createDispatchContext: createdDispatch,
  markWorkerDispatchReady: namedDispatch,
  completeDispatch: namedDispatch,
  failDispatch: namedDispatch,
  abandonWorkerDispatch: namedDispatch,
  failWorkerStart: namedDispatch,
  transitionLifecycle: (params) => {
    if (typeof params !== 'object' || params === null) {
      return undefined
    }
    const id = 'id' in params ? params.id : undefined
    const entity = 'entity' in params ? params.entity : undefined
    // A worker row is keyed by its dispatch id; a task's mailboxes are unknown here.
    return typeof id === 'string' && (entity === 'dispatch' || entity === 'worker')
      ? [`dispatch:${id}`]
      : undefined
  },
  recordWorkerStage: () => [],
  recordWorkerProgress: () => [],
  recordAttemptObservation: () => []
}

/**
 * Runs a store's mutation, then wakes the crews it can change, naming them from the mutation's first
 * argument and result. Nested writes coalesce and rolled-back reads compare equal.
 */
export function notifyCrewAfter<T>(
  db: OrchestrationDb,
  name: CrewMutation,
  input: unknown,
  mutate: () => T
): T {
  const scoped = (progressMutations.has(name) || dispatchMutations.has(name)) && dispatchOf(input)
  const noticed = noticedMutations.has(name)
  const [result, written] =
    scoped || noticed ? collectDispatchWrites(db, mutate, !noticed) : [mutate(), null]
  if (
    typeof result === 'object' &&
    result !== null &&
    'types' in result &&
    Array.isArray(result.types) &&
    result.types.every((type) => type === 'heartbeat')
  ) {
    return result
  }
  if (
    typeof result === 'object' &&
    result !== null &&
    'duplicate' in result &&
    result.duplicate === true &&
    name === 'recordAttemptObservation'
  ) {
    return result
  }
  if (name === 'recordAttemptObservation') {
    if (
      input &&
      typeof input === 'object' &&
      'dispatchId' in input &&
      typeof input.dispatchId === 'string'
    ) {
      db.workerDockSources?.changedDispatch(input.dispatchId)
    }
  } else if (name === 'resetAll' || name === 'resetTasks') {
    db.workerDockSources?.forgetWorkers()
  } else if (name === 'resetMessages') {
    db.workerDockSources?.changedHistory()
  }
  const mailboxes = mailboxScopes[name]?.(input, result)
  const notify = (change: CrewInvalidation) =>
    db.crewChanges.notify(
      mailboxes ? Object.assign(change, { trafficAddresses: new Set(mailboxes) }) : change
    )
  const runParties = name === 'createRun' ? runCoordinatorParties(input) : null
  const closedFor = name === 'closeQuestionsForDispatch' ? dispatchOf(input) : undefined
  if (scoped && written) {
    written.dispatchIds.add(scoped)
    notify(
      scopedCrewChange([progressMutations.has(name) ? 'assignments' : 'topology'], {
        dispatchIds: written.dispatchIds
      })
    )
  } else if (noticed && written) {
    // Includes a Task's Dispatches when the Task changed: a completed Task hides its failures.
    for (const id of written.dispatchIds) {
      db.workerDockSources?.changedDispatch(id)
    }
    // Nothing noticed: the call wrote no row a crew shows.
    if (written.dispatchIds.size > 0) {
      notify(
        scopedCrewChange(['topology'], {
          dispatchIds: written.dispatchIds,
          ...(written.created.size > 0
            ? { parties: createdDispatchParties(db, written.created) }
            : {})
        })
      )
    }
  } else if (runParties) {
    notify(scopedCrewChange(['topology'], { parties: runParties }))
  } else if (closedFor) {
    // One Dispatch's questions and helper mail: the crews showing that Dispatch read them.
    notify(scopedCrewChange(['traffic'], { dispatchIds: new Set([closedFor]) }))
  } else {
    notify(new Set([trafficMutations.has(name) ? 'traffic' : 'topology']))
  }
  return result
}

export function notifyCrewOfMessage(db: OrchestrationDb, message: MessageRow): void {
  if (message.type === 'worker_done' && message.to_handle.startsWith('orca_session_id:')) {
    db.workerDockSources?.invalidate(message.to_handle.slice('orca_session_id:'.length))
  }
  if (message.type !== 'heartbeat') {
    const notice: CrewInvalidation =
      message.delivery_contract === 'legacy_direct'
        ? new Set(['topology'])
        : Object.assign(new Set(['traffic'] as const), {
            trafficAddresses: new Set([message.from_handle, message.to_handle])
          })
    db.crewChanges.notify(notice)
  }
}

/** Runs a terminal release's settlement, then wakes every crew if the release moved. */
export function notifyCrewIfReleaseMoved<T>(
  db: OrchestrationDb,
  resourceId: string,
  settle: () => T,
  settledState: (result: T) => string | null
): T {
  const resource = db.workerTerminals.getWorkerTerminalResource(resourceId)
  const before = resource?.release_state
  const result = settle()
  if (before !== settledState(result)) {
    if (resource?.worktree_id) {
      cleanupGate.changed(cleanupTarget(resource.worktree_id))
    }
    db.crewChanges.notify(new Set(['topology']))
  }
  return result
}
