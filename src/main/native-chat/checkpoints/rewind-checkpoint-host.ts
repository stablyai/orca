import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../agent-session-wire/host/structured-agent-session-host-types'
import {
  hostStructuredAgentSessionCurrentWork,
  type StructuredAgentSessionCurrentWorkHost
} from '../agent-session-wire/observations/structured-agent-session-host-current-work'
import {
  rewindCheckpointStorage,
  type RewindCheckpointJournalDatabase
} from './rewind-checkpoint-storage'
import { RewindCheckpointService, type RewindFileRestoreOutcome } from './rewind-checkpoint-service'
import {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  createRestoreFenceDeadline,
  normalizeWorkspaceWslDistro,
  resolveWorkspaceScope,
  WorkspaceRestoreWaitTimeoutError,
  workspaceScopesOverlap,
  type WorkspaceScope
} from './rewind-checkpoint-workspace-scope'

export type StructuredAgentSessionRewindCheckpoints = {
  captureTurnBaseline: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    skipSnapshot?: boolean
  ) => Promise<void>
  checkRewindCheckpoint: (
    sessionId: string,
    itemId: string,
    signal?: AbortSignal
  ) => Promise<AgentSessionRewindCheckpointAvailability>
  preflightRestoreForRewind: (
    sessionId: string,
    itemId: string
  ) => Promise<AgentSessionRewindReason | null>
  restoreForRewind: (
    sessionId: string,
    itemId: string,
    operationId: string
  ) => Promise<RewindFileRestoreOutcome>
  pruneAfterRewind: (sessionId: string, removedItemIds: readonly string[]) => Promise<void>
  wrapObserveCommittedRows: (
    upstream?: StructuredAgentSessionHostDeps['observeCommittedRows']
  ) => NonNullable<StructuredAgentSessionHostDeps['observeCommittedRows']>
  deleteSessionCheckpoints: (sessionId: string) => Promise<void>
  /** Resolves once no background Git of these chats is left in their folder. */
  stopIndexPasses: (sessionIds: readonly string[]) => Promise<void>
  /** A background pass outlives the app unless it is stopped on quit. */
  dispose: () => void
}

type RewindCheckpointHostDeps = Pick<
  StructuredAgentSessionHostDeps,
  | 'logger'
  | 'checkpointFolder'
  | 'resolveWorkspacePath'
  | 'isRewindCheckpointsEnabled'
  | 'subscribeRewindCheckpointsChanged'
> & {
  store: Pick<StructuredAgentSessionHostDeps['store'], 'getRecord'> &
    StructuredAgentSessionCurrentWorkHost['store']
  agents: {
    registration: (
      provider: Parameters<StructuredAgentSessionHostDeps['agents']['registration']>[0]
    ) => { definition: { capabilities: { rewind?: boolean } } } | null | undefined
  }
  journalDatabase: RewindCheckpointJournalDatabase
}

function createRewindCheckpointServiceSlot(
  createService: () => RewindCheckpointService,
  readSubscribeChanged: () => RewindCheckpointHostDeps['subscribeRewindCheckpointsChanged']
): {
  get: () => RewindCheckpointService
  current: () => RewindCheckpointService | null
  dispose: () => void
} {
  let service: RewindCheckpointService | null = null
  let stopWatch: (() => void) | null = null
  let disposed = false
  return {
    get: () => {
      if (!service) {
        service = createService()
        if (disposed) {
          service.dispose()
        } else {
          const active = service
          stopWatch = readSubscribeChanged()?.(() => active.cancelDisabledIndexPasses()) ?? null
        }
      }
      return service
    },
    current: () => service,
    dispose: () => {
      disposed = true
      stopWatch?.()
      stopWatch = null
      service?.dispose()
    }
  }
}

export function createStructuredAgentSessionRewindCheckpoints(
  readHost: () => {
    deps: RewindCheckpointHostDeps
    sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
    conversationDelivery?: { loop: { isRunning: (id: string) => boolean } }
    runtimeState: {
      hasDeliveryWork: (id: string) => boolean
      startFlights?: { has: (id: string) => boolean; startingSessionIds: () => string[] }
    }
    clientDelivery: { childWorkOpen: (id: string) => boolean }
    now: () => number
  }
): StructuredAgentSessionRewindCheckpoints {
  const isCheckpointsEnabledForSession = (sessionId: string): boolean => {
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    return !record || deps.isRewindCheckpointsEnabled?.(record.location) !== false
  }

  const serviceSlot = createRewindCheckpointServiceSlot(
    () => {
      const { deps, now } = readHost()
      return new RewindCheckpointService(
        rewindCheckpointStorage(deps.journalDatabase),
        deps.logger,
        now,
        undefined,
        isCheckpointsEnabledForSession
      )
    },
    () => readHost().deps.subscribeRewindCheckpointsChanged
  )
  const getService = serviceSlot.get

  const resolveSessionDirectory = async (
    sessionId: string,
    signal?: AbortSignal,
    failClosedOnRestoreTimeout = false
  ): Promise<{ cwd: string; wslDistro: string | null } | null> => {
    if (signal?.aborted) {
      return null
    }
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    const inFolder = (folder: string) => {
      const cwd = deps.checkpointFolder(record.location, folder)
      return cwd ? { cwd, wslDistro: record.location.wslDistro ?? null } : null
    }
    if (record.launchDirectory) {
      return inFolder(record.launchDirectory)
    }
    if (!deps.resolveWorkspacePath) {
      return null
    }
    const deadline = failClosedOnRestoreTimeout
      ? createRestoreFenceDeadline(signal, ACTIVE_RESTORE_SCOPE_TIMEOUT_MS)
      : null
    try {
      const resolved = deps.resolveWorkspacePath(record.location.workspaceId)
      const waitSignal = deadline?.signal ?? signal
      const cwd = await (waitSignal ? waitForPromiseWithSignal(resolved, waitSignal) : resolved)
      return cwd ? inFolder(cwd) : null
    } catch {
      if (
        deadline?.timedOut() &&
        !signal?.aborted &&
        serviceSlot.current()?.hasActiveRestore(sessionId)
      ) {
        throw new WorkspaceRestoreWaitTimeoutError()
      }
      return null
    } finally {
      deadline?.cleanup()
    }
  }

  // A checkpoint taken through a drive letter could restore over whatever the letter names now.
  const checkpointFolderHolds = (sessionId: string, cwd: string): boolean => {
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    return !record || deps.checkpointFolder(record.location, cwd) === cwd
  }

  const isWorkspaceBusy = async (
    cwd: string,
    wslDistro: string | null,
    excludingSessionId: string,
    signal?: AbortSignal
  ): Promise<boolean> => {
    if (signal?.aborted) {
      return false
    }
    const { deps, sessions, conversationDelivery, runtimeState, clientDelivery } = readHost()
    const targetRecord = deps.store.getRecord(excludingSessionId)
    const targetWorkspaceId = targetRecord?.location.workspaceId
    const targetDistro = normalizeWorkspaceWslDistro(cwd, wslDistro)
    let targetScope: WorkspaceScope | null = null
    const candidateSessionIds = new Set<string>([
      ...sessions.keys(),
      ...(runtimeState.startFlights?.startingSessionIds() ?? [])
    ])
    for (const otherId of candidateSessionIds) {
      if (signal?.aborted) {
        return false
      }
      if (otherId === excludingSessionId) {
        continue
      }
      const otherRecord = deps.store.getRecord(otherId)
      if (!otherRecord) {
        continue
      }
      // Filter directory overlap BEFORE querying journal current work so unrelated chats pay zero reads.
      let overlaps =
        targetWorkspaceId !== undefined && otherRecord.location.workspaceId === targetWorkspaceId
      if (!overlaps) {
        const otherDir = await resolveSessionDirectory(otherId, signal)
        if (!otherDir) {
          continue
        }
        if (normalizeWorkspaceWslDistro(otherDir.cwd, otherDir.wslDistro) !== targetDistro) {
          continue
        }
        if (otherDir.cwd === cwd) {
          overlaps = true
        } else {
          targetScope ??= await resolveWorkspaceScope(cwd, wslDistro, {
            resolveWslTopLevel: true,
            resolveWslRealPath: true,
            ...(signal ? { signal } : {})
          })
          const otherScope = await resolveWorkspaceScope(otherDir.cwd, otherDir.wslDistro, {
            resolveWslRealPath: true,
            ...(signal ? { signal } : {})
          })
          overlaps = workspaceScopesOverlap(targetScope, otherScope)
        }
      }
      if (!overlaps) {
        continue
      }
      const active =
        (runtimeState.startFlights?.has(otherId) ?? false) ||
        (conversationDelivery?.loop.isRunning(otherId) ?? false) ||
        runtimeState.hasDeliveryWork(otherId) ||
        clientDelivery.childWorkOpen(otherId) ||
        (
          await hostStructuredAgentSessionCurrentWork(
            { store: deps.store, sessions },
            otherId,
            signal
          ).catch(() => null)
        )?.working() === true
      if (active) {
        return true
      }
    }
    return false
  }

  return {
    captureTurnBaseline: async (sessionId, clientMessageId, signal, skipSnapshot) => {
      const { deps } = readHost()
      const record = deps.store.getRecord(sessionId)
      const checkpointsEnabled =
        !record || deps.isRewindCheckpointsEnabled?.(record.location) !== false
      const shouldCapture =
        skipSnapshot !== true &&
        checkpointsEnabled &&
        Boolean(record && deps.agents.registration(record.provider)?.definition.capabilities.rewind)
      const workspaceId = record?.location.workspaceId
      const currentService = serviceSlot.current()
      if (!shouldCapture) {
        if (!checkpointsEnabled) {
          void currentService?.stopIndexPasses([sessionId])
        }
        if (currentService?.hasActiveRestore(sessionId)) {
          const dir = await resolveSessionDirectory(sessionId, signal, true)
          if (signal?.aborted) {
            return
          }
          await currentService.waitForWorkspaceRestore(
            dir?.cwd ?? null,
            dir?.wslDistro ?? null,
            signal,
            sessionId,
            workspaceId
          )
        }
        return
      }
      const dir = await resolveSessionDirectory(
        sessionId,
        signal,
        Boolean(currentService?.hasActiveRestore(sessionId))
      )
      if (signal?.aborted) {
        return
      }
      if (!dir) {
        if (currentService?.hasActiveRestore(sessionId) && workspaceId !== undefined) {
          await currentService.waitForWorkspaceRestore(null, null, signal, sessionId, workspaceId)
        }
        return
      }
      await getService().captureTurnBaseline({
        sessionId,
        itemId: agentJournalSubmissionKey(clientMessageId),
        cwd: dir.cwd,
        wslDistro: dir.wslDistro,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        signal
      })
    },
    checkRewindCheckpoint: async (sessionId, itemId, signal) => {
      const availability = await getService().checkRewindCheckpoint({
        sessionId,
        itemId,
        isWorkspaceBusy,
        checkpointFolderHolds,
        signal
      })
      if (
        !availability.canRestoreFiles &&
        availability.reason === 'no-checkpoint' &&
        !isCheckpointsEnabledForSession(sessionId)
      ) {
        return { ...availability, checkpointsDisabled: true }
      }
      return availability
    },
    preflightRestoreForRewind: (sessionId, itemId) =>
      getService().preflightRestoreForRewind({
        sessionId,
        itemId,
        isWorkspaceBusy,
        checkpointFolderHolds
      }),
    restoreForRewind: (sessionId, itemId, operationId) => {
      const workspaceId = readHost().deps.store.getRecord(sessionId)?.location.workspaceId
      return getService().restoreForRewind({
        sessionId,
        itemId,
        operationId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        isWorkspaceBusy,
        checkpointFolderHolds
      })
    },
    pruneAfterRewind: (sessionId, removedItemIds) =>
      getService().pruneAfterRewind(sessionId, removedItemIds),
    wrapObserveCommittedRows: (upstream) => (sessionId, journal, rows) => {
      upstream?.(sessionId, journal, rows)
      const removed = rows?.publication?.removedItemIds
      if (removed && removed.length > 0) {
        const rewind = readHost().deps.store.getRecord(sessionId)?.rewind
        const keepFailedTarget =
          rewind?.filesRestored === false
            ? new Set([rewind.itemId, ...(rewind.providerItemId ? [rewind.providerItemId] : [])])
            : null
        const toPrune = keepFailedTarget
          ? removed.filter((id) => !keepFailedTarget.has(id))
          : removed
        if (toPrune.length > 0) {
          void getService().pruneAfterRewind(sessionId, toPrune)
        }
      }
    },
    deleteSessionCheckpoints: (sessionId) => getService().deleteSessionCheckpoints(sessionId),
    stopIndexPasses: async (sessionIds) => serviceSlot.current()?.stopIndexPasses(sessionIds),
    dispose: () => serviceSlot.dispose()
  }
}
