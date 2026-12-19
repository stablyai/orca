import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../agent-session-wire/host/structured-agent-session-host-types'
import { hostStructuredAgentSessionCurrentWork } from '../agent-session-wire/observations/structured-agent-session-host-current-work'
import type { RewindCheckpointService } from './rewind-checkpoint-service'
import {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  createRestoreFenceDeadline,
  normalizeWorkspaceWslDistro,
  resolveWorkspaceScope,
  WorkspaceRestoreWaitTimeoutError,
  workspaceScopesOverlap,
  type WorkspaceScope
} from './rewind-checkpoint-workspace-scope'

/** The live host a busy-check closure reads, plus the checkpoint service it may find mid-restore. */
export type RewindCheckpointBusyCheckHost = {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  conversationDelivery?: { loop: { isRunning: (id: string) => boolean } }
  runtimeState: {
    hasDeliveryWork: (id: string) => boolean
    startFlights?: {
      has: (id: string) => boolean
      startingSessionIds: () => string[]
    }
  }
  clientDelivery: { childWorkOpen: (id: string) => boolean }
  now: () => number
}

/**
 * Where a session's chat runs (its recorded launch directory, else its workspace's resolved root), and
 * whether another session's chat works in the same directory or an overlapping workspace scope.
 */
export function createRewindCheckpointBusyCheck(
  readHost: () => RewindCheckpointBusyCheckHost,
  getService: () => RewindCheckpointService | null
) {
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
    const wslDistro = record.location.wslDistro ?? null
    if (record.launchDirectory) {
      return { cwd: record.launchDirectory, wslDistro }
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
      return cwd ? { cwd, wslDistro } : null
    } catch {
      if (deadline?.timedOut() && !signal?.aborted && getService()?.hasActiveRestore(sessionId)) {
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
  return { resolveSessionDirectory, isWorkspaceBusy }
}
