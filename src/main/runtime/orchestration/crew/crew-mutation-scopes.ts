// Which crews a mutation can change: the Dispatches it wrote, and the parties of what it created.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from '../db/orchestration-db'

export const dispatchOf = (value: unknown): string | undefined =>
  typeof value === 'string'
    ? value
    : typeof value === 'object' &&
        value !== null &&
        'dispatchId' in value &&
        typeof value.dispatchId === 'string'
      ? value.dispatchId
      : undefined

/** Progress writes change one shown row's stage or liveness, never who a crew shows: patched, not rebuilt. */
const PROGRESS_MUTATIONS = [
  'recordWorkerStage',
  'recordWorkerProgress',
  'markWorkerDispatchReady',
  'recordAttemptObservation'
] as const

/** Lifecycle writes about one existing Dispatch (or one remote attachment, keyed by it). */
const DISPATCH_MUTATIONS = [
  'reconcileFederatedWorkerStart',
  'reconcileMissingWorkerTerminal',
  'failWorkerStart',
  'markWorkerStartUnknown',
  'beginWorkerStop',
  'settleWorkerStop',
  'markWorkerStopUnknown',
  'recordWorkerStopReason',
  'abandonWorkerDispatch',
  'completeDispatch',
  'failDispatch',
  'markRemoteAttachmentReady',
  'recordRemoteAttachmentStage',
  'updateRemoteAttachmentSetupEvidence',
  'failRemoteAttachment',
  'beginRemoteAttachmentStop',
  'settleRemoteAttachmentStop',
  'markRemoteAttachmentStopUnknown',
  'requestRemoteAttachmentTerminalRelease',
  'settleDeadRemoteAttachmentTerminalRelease',
  'settleRemoteAttachmentInRelayTransaction'
] as const

/** Task and Dispatch writes whose every crew-visible effect the worker status notice names: the
 *  Dispatches they wrote, and the parties of the ones they created. Anything they write that no
 *  notice names (a Task with no Dispatch) is a row no crew shows. */
const NOTICED_MUTATIONS = [
  'createDispatchContext',
  'createStartingWorkerDispatch',
  'prepareStartingWorkerAuthority',
  'completeActiveDispatchesForTask',
  'failActiveDispatchForTask',
  'settleWorkerReport',
  'settleWorkerReportInTransaction',
  'promoteReadyTasks',
  'updateTaskStatus',
  'transitionLifecycle',
  'createWorkerTerminalResourceStatement',
  'transferWorkerTerminalResourceStatement',
  'rekeyWorkerTerminalResourcePaneKey',
  'refileWorkerTerminalResources'
] as const

/** Mail and question writes: they change what a crew's rows say, not who it shows. */
const TRAFFIC_MUTATIONS = [
  'routeDirectMessagePage',
  'routeUnreadDispatchMailboxToRunMailbox',
  'routeForeignDirectMessagesToOwnedMailboxes',
  'registerFederatedQuestion',
  'answerRemoteQuestion',
  'convertLifecycleMessageToRejection',
  'createQuestion',
  'answerQuestion',
  'closeQuestionsForDispatch',
  'createGate',
  'resolveGate',
  'timeoutGate'
] as const

/** Writes that name no one: every crew re-reads who it shows. */
type TopologyMutation =
  | 'createRemoteDispatchAttachment'
  | 'prepareRemoteAttachmentAuthority'
  | 'mergeWorkerStartOptions'
  | 'createRun'
  | 'settleDeadWorkerTerminalReleases'
  | 'resetAll'
  | 'resetTasks'
  | 'resetMessages'

export type CrewMutation =
  | (
      | typeof PROGRESS_MUTATIONS
      | typeof DISPATCH_MUTATIONS
      | typeof NOTICED_MUTATIONS
      | typeof TRAFFIC_MUTATIONS
    )[number]
  | TopologyMutation

export const progressMutations: ReadonlySet<CrewMutation> = new Set(PROGRESS_MUTATIONS)
export const dispatchMutations: ReadonlySet<CrewMutation> = new Set(DISPATCH_MUTATIONS)
export const noticedMutations: ReadonlySet<CrewMutation> = new Set(NOTICED_MUTATIONS)
export const trafficMutations: ReadonlySet<CrewMutation> = new Set(TRAFFIC_MUTATIONS)

type DispatchWrites = { dispatchIds: Set<string>; created: Set<string> }

/** Collects every Dispatch the call wrote, by the worker status notice; null once one was removed
 *  (or `createsNothing` and one was created). */
export function collectDispatchWrites<T>(
  db: OrchestrationDb,
  run: () => T,
  createsNothing: boolean
): [T, DispatchWrites | null] {
  let writes: DispatchWrites | null = { dispatchIds: new Set(), created: new Set() }
  const previous = db.crewDispatchNotice
  db.crewDispatchNotice = (id, change) => {
    previous?.(id, change)
    if (!writes) {
      return
    }
    if (!id || change === 'deleted' || (change === 'inserted' && createsNothing)) {
      writes = null
    } else {
      writes.dispatchIds.add(id)
      if (change === 'inserted') {
        writes.created.add(id)
      }
    }
  }
  try {
    return [run(), writes]
  } finally {
    db.crewDispatchNotice = previous
  }
}

const party = lazyZodSchema(() => z.string().nullish())
const CreatedDispatchParties = lazyZodSchema(() =>
  z.object({
    run_id: z.string(),
    creator_orca_session_id: party,
    creator_handle: party,
    creator_pane_key: party,
    assignee_orca_session_id: party,
    assignee_handle: party,
    assignee_pane_key: party
  })
)

/** New Dispatches' Runs (as `run:<id>`) and their creators and assignees: one keyed read per create,
 *  so a crew that shows none of them skips the rebuild. */
export function createdDispatchParties(db: OrchestrationDb, ids: Set<string>): Set<string> {
  const rows = CreatedDispatchParties.array().parse(
    db.db
      .prepare(
        `SELECT ${Object.keys(CreatedDispatchParties.shape).join(', ')} FROM dispatch_contexts
        WHERE id IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify([...ids]))
  )
  const parties = new Set<string>()
  for (const { run_id: run, ...identities } of rows) {
    parties.add(`run:${run}`)
    for (const value of Object.values(identities)) {
      if (value) {
        parties.add(value)
      }
    }
  }
  return parties
}

const RunCoordinator = lazyZodSchema(() =>
  z.object({
    coordinatorHandle: party,
    coordinatorPaneKey: party,
    coordinatorOrcaSessionId: party
  })
)

/** A new Run names only its coordinator; the crew showing that party reads it. */
export function runCoordinatorParties(params: unknown): Set<string> | null {
  const parsed = RunCoordinator.safeParse(params)
  if (!parsed.success) {
    return null
  }
  const parties = new Set<string>()
  for (const value of Object.values(parsed.data)) {
    if (value) {
      parties.add(value)
    }
  }
  return parties.size > 0 ? parties : null
}
