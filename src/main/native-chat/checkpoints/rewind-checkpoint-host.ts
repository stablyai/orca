import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import type {
  AgentSessionRewindCheckpointAvailability,
  AgentSessionTurnDiffBounds
} from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/host/structured-agent-session-host-types'
import {
  createRewindCheckpointBusyCheck,
  type RewindCheckpointBusyCheckHost
} from './rewind-checkpoint-busy-check'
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
  turnDiffBounds: (
    sessionId: string,
    itemId: string,
    signal?: AbortSignal,
    filePath?: string
  ) => Promise<AgentSessionTurnDiffBounds | null>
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

export function createStructuredAgentSessionRewindCheckpoints(
  readHost: () => RewindCheckpointBusyCheckHost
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

  const { resolveSessionDirectory, isWorkspaceBusy } = createRewindCheckpointBusyCheck(
    readHost,
    () => service
  )

  return {
    captureTurnBaseline: async (sessionId, clientMessageId, signal, skipSnapshot) => {
      const { deps } = readHost()
      const record = deps.store.getRecord(sessionId)
      const shouldCapture =
        skipSnapshot !== true &&
        Boolean(record && deps.agents.registration(record.provider)?.definition.capabilities.rewind)
      const workspaceId = record?.location.workspaceId
      if (!shouldCapture) {
        if (service?.hasActiveRestore(sessionId)) {
          const dir = await resolveSessionDirectory(sessionId, signal, true)
          if (signal?.aborted) {
            return
          }
          await service.waitForWorkspaceRestore(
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
        Boolean(service?.hasActiveRestore(sessionId))
      )
      if (signal?.aborted) {
        return
      }
      if (!dir) {
        if (service?.hasActiveRestore(sessionId) && workspaceId !== undefined) {
          await service.waitForWorkspaceRestore(null, null, signal, sessionId, workspaceId)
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
    checkRewindCheckpoint: (sessionId, itemId, signal) =>
      getService().checkRewindCheckpoint({
        sessionId,
        itemId,
        isWorkspaceBusy,
        signal
      }),
    turnDiffBounds: (sessionId, itemId, signal, filePath) => {
      const record = readHost().deps.store.getRecord(sessionId)
      return getService().turnDiffBounds({
        sessionId,
        itemId,
        filePath,
        signal,
        // Why: a chat's files are named from its session's directory, unless it was adopted from a
        // sub-folder of its workspace, from whose root they are then named.
        fromSessionDirectory:
          record?.launchDirectory === undefined ||
          isFloatingWorkspaceId(record.location.workspaceId)
      })
    },
    preflightRestoreForRewind: (sessionId, itemId) =>
      getService().preflightRestoreForRewind({
        sessionId,
        itemId,
        isWorkspaceBusy
      }),
    restoreForRewind: (sessionId, itemId, operationId) => {
      const workspaceId = readHost().deps.store.getRecord(sessionId)?.location.workspaceId
      return getService().restoreForRewind({
        sessionId,
        itemId,
        operationId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        isWorkspaceBusy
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
    deleteSessionCheckpoints: (sessionId) => getService().deleteSessionCheckpoints(sessionId)
  }
}
