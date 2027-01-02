import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import {
  isExecutionHostPartition,
  type WorkspaceSessionPartitionId
} from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { noteRequestWrite } from '../../../persistence/request-write-scope'
import type { DurableProfileStateMutation } from '../../../persistence/loading-store/store-runtime-state'
import { profileStateWriterFailureOutcome } from '../../../persistence/profile-state/writer/profile-state-writer-errors'
import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import type { WorkspaceSessionWriteListener } from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import type { RuntimeStore, RuntimeStoreParts } from '../runtime-store-contract'
import { withCatalogReads, type CatalogReads } from './catalog-reads-fixture'
import { fillMissing, unstubbed } from './store-fake-members'

type SessionMember =
  | 'getWorkspaceSession'
  | 'getWorkspaceSessionHostIds'
  | 'getAllWorkspaceSessionPartitionIds'
  | 'onWorkspaceSessionWritten'
  | 'onWorkspaceSessionOperationEnded'
  | 'applyLayoutCommand'
  | 'runDurableMutation'
  | 'flushPendingOrThrowAsync'

type SessionMembers = Required<Pick<RuntimeStore, SessionMember>>

export type SessionStoreFake = Partial<SessionMembers> & {
  parts?: { [Part in keyof RuntimeStoreParts]?: Partial<RuntimeStoreParts[Part]> }
}

/** One durable mutation at a time, each flushed before it answers, as the Store runs them. */
function serialDurableMutations(store: Pick<RuntimeStore, 'flushPendingOrThrowAsync'>) {
  let pending = Promise.resolve()
  return <Value>(mutate: () => DurableProfileStateMutation<Value>): Promise<Value> => {
    const write = pending.then(async () => {
      const mutation = mutate()
      if (mutation.persist === false) {
        return mutation.value
      }
      try {
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
      } catch (error) {
        if (profileStateWriterFailureOutcome(error) !== 'indeterminate') {
          mutation.rollback?.()
        }
        throw error
      }
      return mutation.value
    })
    pending = write.then(
      () => {},
      () => {}
    )
    // As the Store's: the request that queued it waits for it.
    noteRequestWrite(write)
    return write
  }
}

/** Gives a store fake the catalog reads and every session member it lacks, over sessions held in memory as the Store's are. */
export function withInMemorySessions<T extends object>(
  fake: T
): T & CatalogReads & Pick<RuntimeStore, SessionMember | 'parts'> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fillMissing below supplies every member of the returned type.
  const store = withCatalogReads(fake) as T &
    CatalogReads &
    SessionMembers &
    Pick<RuntimeStore, 'parts'>
  // Reads the test replaced cannot show a write to the sessions here, so such a write must not pass silently.
  const replacesReads = store.getWorkspaceSession !== undefined
  const sessions = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>([
    [LOCAL_EXECUTION_HOST_ID, getDefaultWorkspaceSession()]
  ])
  const listeners = new Set<WorkspaceSessionWriteListener>()
  const members: SessionMembers = {
    getWorkspaceSession: (hostId) =>
      sessions.get(resolveHostId(hostId)) ?? getDefaultWorkspaceSession(),
    getWorkspaceSessionHostIds: () => [...sessions.keys()].filter(isExecutionHostPartition),
    // A test that names its hosts names its partitions.
    getAllWorkspaceSessionPartitionIds: () => store.getWorkspaceSessionHostIds(),
    onWorkspaceSessionWritten: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    onWorkspaceSessionOperationEnded: () => () => {},
    flushPendingOrThrowAsync: async () => {},
    runDurableMutation: serialDurableMutations(store),
    applyLayoutCommand: async (command, hostIds = []) => {
      const partition = resolveHostId(hostIds[0])
      const { session, value } = applyCommandToSession(
        partition,
        store.getWorkspaceSession(partition),
        command
      )
      if (session) {
        store.parts.sessionSnapshots.setWorkspaceSession(session, partition)
      }
      return value
    }
  }
  const snapshots: RuntimeStoreParts['sessionSnapshots'] = {
    setWorkspaceSession: replacesReads
      ? unstubbed('sessionSnapshots.setWorkspaceSession')
      : (session, hostId) => {
          const partition = resolveHostId(hostId)
          sessions.set(partition, session)
          for (const listener of listeners) {
            listener(partition)
          }
        },
    patchWorkspaceSession: (patch, hostId) =>
      store.parts.sessionSnapshots.setWorkspaceSession(
        { ...store.getWorkspaceSession(hostId), ...patch },
        hostId
      ),
    retireTerminalSurfaceRows: (retire, _written, hostId) => {
      const current = store.getWorkspaceSession(hostId)
      const next = retire(current)
      if (next === current) {
        return false
      }
      store.parts.sessionSnapshots.setWorkspaceSession(next, hostId)
      return true
    },
    editSleepingAgentSession: unstubbed('sessionSnapshots.editSleepingAgentSession'),
    retireRecoveredTexts: unstubbed('sessionSnapshots.retireRecoveredTexts'),
    stageWorkspaceSessionBeforeUnload: unstubbed(
      'sessionSnapshots.stageWorkspaceSessionBeforeUnload'
    )
  }
  fillMissing(store, { ...members, parts: {} })
  fillMissing(store.parts, { sessionSnapshots: {}, bots: {} })
  // Every command about a bot asks whether one is being moved.
  fillMissing(store.parts.bots, {
    getLeavingBots: () => new Set(),
    getBotOldOwners: () => [],
    getOurBots: () => Reflect.get(store, 'getBots')?.() ?? [],
    hasCutMove: () => false
  })
  fillMissing(store.parts.sessionSnapshots, snapshots)
  return store
}
