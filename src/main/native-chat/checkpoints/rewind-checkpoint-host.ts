import { realpath, stat } from 'node:fs/promises'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { agentSessionOperationDirectory } from '../../runtime/agent-session/launch/agent-session-launch-directory'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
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
  rememberLaunchDirectory: (sessionId: string, cwd: string, workspaceRoot: string) => void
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
  // A scoped chat snapshots its own checkout but can write anywhere in the workspace.
  const launches = new Map<string, { cwd: string; workspaceRoot: string }>()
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
    sessionId: string,
    signal?: AbortSignal,
    failClosedOnRestoreTimeout = false
  ): Promise<{ cwd: string; workspaceRoot: string | null; wslDistro: string | null } | null> => {
    if (signal?.aborted) {
      return null
    }
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    const wslDistro = record.location.wslDistro ?? null
    const deadline = failClosedOnRestoreTimeout
      ? createRestoreFenceDeadline(signal, ACTIVE_RESTORE_SCOPE_TIMEOUT_MS)
      : null
    try {
      const pin = isFloatingWorkspaceId(record.location.workspaceId)
        ? undefined
        : record.launchDirectory
      const launch = pin ? launches.get(sessionId) : undefined
      // A running provider already has a verified folder. Don't wait for another catalog scan.
      const resolved = pin
        ? realpath(pin).then(async (cwd) => {
            // Before the first launch, only the workspace can vouch for a legacy alias.
            if (!launch && cwd !== pin) {
              return agentSessionOperationDirectory(deps, record)
            }
            return (!launch || cwd === launch.cwd) && (await stat(cwd)).isDirectory() ? cwd : null
          })
        : agentSessionOperationDirectory(deps, record)
      const waitSignal = deadline?.signal ?? signal
      const cwd = await (waitSignal ? waitForPromiseWithSignal(resolved, waitSignal) : resolved)
      // A pin alone identifies the checkout, never the full write scope during startup.
      const workspaceRoot = pin ? (launch?.workspaceRoot ?? null) : cwd
      return cwd ? { cwd, workspaceRoot, wslDistro } : null
    } catch {
      if (deadline?.timedOut() && !signal?.aborted && service?.hasActiveRestore(sessionId)) {
        throw new WorkspaceRestoreWaitTimeoutError()
      }
      return null
    } finally {
      deadline?.cleanup()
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
        if (
          otherDir?.workspaceRoot &&
          normalizeWorkspaceWslDistro(otherDir.workspaceRoot, otherDir.wslDistro) !== targetDistro
        ) {
          continue
        }
        // An unresolved folder can still have a live writer.
        if (!otherDir?.workspaceRoot || otherDir.workspaceRoot === cwd) {
          overlaps = true
        } else {
          targetScope ??= await resolveWorkspaceScope(cwd, wslDistro, {
            resolveWslTopLevel: true,
            resolveWslRealPath: true,
            ...(signal ? { signal } : {})
          })
          const otherScope = await resolveWorkspaceScope(
            otherDir.workspaceRoot,
            otherDir.wslDistro,
            {
              resolveWslRealPath: true,
              ...(signal ? { signal } : {})
            }
          )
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
    rememberLaunchDirectory: (sessionId, cwd, workspaceRoot) => {
      launches.set(sessionId, { cwd, workspaceRoot })
    },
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
            dir?.workspaceRoot ?? null,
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
        if (service?.hasActiveRestore(sessionId)) {
          await service.waitForWorkspaceRestore(null, null, signal, sessionId, workspaceId)
        }
        return
      }
      await getService().captureTurnBaseline({
        sessionId,
        itemId: agentJournalSubmissionKey(clientMessageId),
        cwd: dir.cwd,
        workspaceRoot: dir.workspaceRoot,
        bindDirectory: record?.launchDirectoryIsCanonical,
        wslDistro: dir.wslDistro,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        signal
      })
    },
    checkRewindCheckpoint: (sessionId, itemId, signal) =>
      getService().checkRewindCheckpoint({ sessionId, itemId, isWorkspaceBusy, signal }),
    preflightRestoreForRewind: (sessionId, itemId) =>
      getService().preflightRestoreForRewind({ sessionId, itemId, isWorkspaceBusy }),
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
    deleteSessionCheckpoints: (sessionId) => {
      launches.delete(sessionId)
      return getService().deleteSessionCheckpoints(sessionId)
    }
  }
}
