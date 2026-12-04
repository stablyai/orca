import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../agent-session-wire/host/structured-agent-session-host-types'
import { hostStructuredAgentSessionCurrentWork } from '../agent-session-wire/observations/structured-agent-session-host-current-work'
import { rewindCheckpointStorage } from './rewind-checkpoint-storage'
import { RewindCheckpointService, type RewindFileRestoreOutcome } from './rewind-checkpoint-service'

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
}

function pathContains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  )
}

async function resolveNormalizedPath(target: string, wslDistro: string | null): Promise<string> {
  if (wslDistro) {
    return target.replace(/\/+$/, '') || '/'
  }
  try {
    return await realpath(target)
  } catch {
    return path.resolve(target)
  }
}

export function createStructuredAgentSessionRewindCheckpoints(
  readHost: () => {
    deps: StructuredAgentSessionHostDeps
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
  let service: RewindCheckpointService | null = null
  const getService = (): RewindCheckpointService => {
    if (!service) {
      const { deps, now } = readHost()
      service = new RewindCheckpointService(
        rewindCheckpointStorage(deps.journalDatabase),
        deps.logger,
        now
      )
    }
    return service
  }

  const resolveSessionDirectory = async (
    sessionId: string
  ): Promise<{ cwd: string; wslDistro: string | null } | null> => {
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    const wslDistro = record.location.wslDistro ?? null
    if (record.launchDirectory) {
      return { cwd: record.launchDirectory, wslDistro }
    }
    if (!deps.resolveWorkspacePath) {
      return null
    }
    try {
      const cwd = await deps.resolveWorkspacePath(record.location.workspaceId)
      return cwd ? { cwd, wslDistro } : null
    } catch {
      return null
    }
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
    let targetNormalized: string | null = null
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
      if (!otherRecord || (otherRecord.location.wslDistro ?? null) !== wslDistro) {
        continue
      }
      // Filter directory overlap BEFORE querying journal current work so unrelated chats pay zero reads.
      let overlaps =
        targetWorkspaceId !== undefined && otherRecord.location.workspaceId === targetWorkspaceId
      if (!overlaps) {
        const otherDir = await resolveSessionDirectory(otherId)
        if (!otherDir) {
          continue
        }
        if (otherDir.cwd === cwd) {
          overlaps = true
        } else {
          targetNormalized ??= await resolveNormalizedPath(cwd, wslDistro)
          const otherNormalized = await resolveNormalizedPath(otherDir.cwd, wslDistro)
          overlaps = wslDistro
            ? targetNormalized === otherNormalized ||
              targetNormalized.startsWith(`${otherNormalized}/`) ||
              otherNormalized.startsWith(`${targetNormalized}/`)
            : pathContains(targetNormalized, otherNormalized) ||
              pathContains(otherNormalized, targetNormalized)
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
      const shouldCapture =
        skipSnapshot !== true &&
        Boolean(record && deps.agents.registration(record.provider)?.definition.capabilities.rewind)
      if (!shouldCapture) {
        if (service?.hasActiveRestore()) {
          const dir = await resolveSessionDirectory(sessionId)
          if (dir) {
            await service.waitForWorkspaceRestore(dir.cwd, dir.wslDistro, signal)
          }
        }
        return
      }
      const dir = await resolveSessionDirectory(sessionId)
      if (!dir) {
        return
      }
      await getService().captureTurnBaseline({
        sessionId,
        itemId: agentJournalSubmissionKey(clientMessageId),
        cwd: dir.cwd,
        wslDistro: dir.wslDistro,
        signal
      })
    },
    checkRewindCheckpoint: (sessionId, itemId, signal) =>
      getService().checkRewindCheckpoint({ sessionId, itemId, isWorkspaceBusy, signal }),
    preflightRestoreForRewind: (sessionId, itemId) =>
      getService().preflightRestoreForRewind({ sessionId, itemId, isWorkspaceBusy }),
    restoreForRewind: (sessionId, itemId, operationId) =>
      getService().restoreForRewind({ sessionId, itemId, operationId, isWorkspaceBusy }),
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
    deleteSessionCheckpoints: (sessionId) => getService().deleteSessionCheckpoints(sessionId)
  }
}
