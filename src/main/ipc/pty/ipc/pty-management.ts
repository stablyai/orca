import { DegradedDaemonPtyProvider } from '../../../daemon/providers/routing/degraded-daemon-pty-provider'
import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import {
  getCurrentDaemonMacTccAttributionHealth,
  getDaemonProvider,
  hasDeferredDaemonInitFailed,
  isDeferredDaemonProvenEmpty
} from '../../../daemon/providers/lifecycle/daemon-provider-state'
import { createDaemonRestartHandler } from './daemon-restart-confirmation'
import {
  getSeveredDaemon,
  parseSeveredDaemonIncarnation,
  readSeveredDaemonStatus,
  restartSeveredDaemon,
  type SeveredDaemonRestartResult
} from '../../../daemon/providers/lifecycle/daemon-host-image-state'
import {
  getAllDaemonAdapters,
  getCurrentDaemonAdapter,
  inventoriesCurrentDaemon
} from '../../../daemon/providers/lifecycle/daemon-provider-routing'
import { isHoldingForNewerProtocolDaemon } from '../../../daemon/providers/routing/daemon-newer-protocol-hold'
import {
  getDaemonFolderAccessMismatch,
  refreshDaemonFolderAccessProbe,
  type DaemonFolderAccessMismatchNotice
} from '../../../daemon/permissions/daemon-folder-access-mismatch'
import type { DaemonFolderAccessResetResult } from '../../../daemon/permissions/daemon-folder-access-reset'
import type { IpcHandleRegistrar } from '../../lazy-ipc-group'
import type { MacDaemonTccAttributionHealth } from '../../../daemon/permissions/daemon-tcc-attribution'
import type { DaemonEndpointIdentity } from '../../../daemon/protocol/daemon-hello-protocol'
import { sameEndpointIdentity } from '../../../daemon/endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonSessionInfo } from '../../../daemon/protocol/daemon-session-info'
import type { DaemonAsyncIoStatus } from '#shared/terminal/daemon/daemon-async-io-health'
import {
  collectOwnerSessions,
  isConfirmedSession,
  listSessionsOfEveryAdapter,
  POLL_INTERVAL_MS,
  POLL_WINDOW_MS,
  stopConfirmedOlderHostSessions,
  stopDaemonSessions,
  type ConfirmedDaemonSession
} from './daemon-session-stop'
import { sleep } from '#shared/timers/sleep'

function getDaemonAdapters(): DaemonPtyAdapter[] {
  const provider = getDaemonProvider()
  return provider ? [...getAllDaemonAdapters(provider)] : []
}

// A live daemon unable to spawn OR a failed lazy daemon start means new terminals lack persistence.
function isDaemonDegraded(): boolean {
  const provider = getDaemonProvider()
  if (!provider) {
    return hasDeferredDaemonInitFailed()
  }
  return (
    provider instanceof DegradedDaemonPtyProvider &&
    provider.routesFreshSpawnsToLocalProvider === true
  )
}

// Match folder-access evidence against the current spawning daemon, never a legacy adapter.
function readCurrentDaemonIdentity(): DaemonEndpointIdentity | null {
  const provider = getDaemonProvider()
  return provider ? getCurrentDaemonAdapter(provider).getDaemonIdentity() : null
}

// With no adapter or current daemon (failed startup) or a held newer-build daemon, unlisted sessions can survive.
function listedEveryGeneration(
  adapters: DaemonPtyAdapter[],
  unlistedVersions: Set<number>
): boolean {
  const provider = getDaemonProvider()
  return (
    adapters.length > 0 &&
    unlistedVersions.size === 0 &&
    !isHoldingForNewerProtocolDaemon() &&
    (!provider || inventoriesCurrentDaemon(provider))
  )
}

async function resolveDaemonAdaptersOrProvenEmpty(): Promise<{
  adapters: DaemonPtyAdapter[]
  provenEmpty: boolean
}> {
  const empty = !getDaemonProvider() && (await isDeferredDaemonProvenEmpty())
  const adapters = getDaemonAdapters()
  return {
    adapters,
    provenEmpty: empty && adapters.length === 0 && !isHoldingForNewerProtocolDaemon()
  }
}

export async function canStopAllSessions(): Promise<boolean> {
  const { provenEmpty } = await resolveDaemonAdaptersOrProvenEmpty()
  const provider = getDaemonProvider()
  return (
    !isHoldingForNewerProtocolDaemon() &&
    (provider ? inventoriesCurrentDaemon(provider) : provenEmpty)
  )
}

// Kill all counts only its first listing; a session started since (CLI, automation) would outlive the quit.
// Polls so the tab sweep's exact kills can settle.
export async function confirmNoDaemonSessionsRemain(): Promise<boolean> {
  const { adapters, provenEmpty } = await resolveDaemonAdaptersOrProvenEmpty()
  if (adapters.length === 0 && provenEmpty) {
    return true
  }
  // Why: neither can change within the poll window, so waiting it out only delays the refusal.
  if (!listedEveryGeneration(adapters, new Set())) {
    return false
  }
  const pollDeadline = Date.now() + POLL_WINDOW_MS
  do {
    const { sessions, unlistedVersions } = await listSessionsOfEveryAdapter(adapters)
    if (sessions.length === 0 && listedEveryGeneration(adapters, unlistedVersions)) {
      return true
    }
    await sleep(POLL_INTERVAL_MS)
  } while (Date.now() < pollDeadline)
  return false
}

export type DaemonManagementHandlerOptions = {
  resetFolderAccess?: (
    identity: DaemonEndpointIdentity | null
  ) => Promise<DaemonFolderAccessResetResult>
  awaitStartupLaunch?: () => Promise<void>
}

export function registerDaemonManagementHandlers(
  ipc: IpcHandleRegistrar,
  options: DaemonManagementHandlerOptions = {}
): void {
  ipc.handle('pty:management:asyncIoHealth', async (): Promise<DaemonAsyncIoStatus> => {
    const provider = getDaemonProvider()
    if (!provider) {
      return { state: 'unverifiable' }
    }
    const adapter = getCurrentDaemonAdapter(provider)
    const identity = adapter.getDaemonIdentity()
    const health = await adapter.getAsyncIoHealth()
    // A result from a replaced endpoint cannot diagnose its successor.
    const current = adapter.getDaemonIdentity()
    return identity &&
      current &&
      sameEndpointIdentity(identity, current) &&
      getDaemonProvider() === provider
      ? health
      : { state: 'unverifiable' }
  })

  ipc.handle('pty:management:unkeptTerminals', () => ({
    unkept: isDaemonDegraded() && getSeveredDaemon() === null
  }))

  // Live terminals may outlast deleted AppImage runtime files; offer verified restart recovery.
  ipc.handle('pty:management:severedDaemon', async () => ({
    severed: await readSeveredDaemonStatus().catch(() => null)
  }))
  ipc.handle(
    'pty:management:restartSeveredDaemon',
    async (_event, args: unknown): Promise<SeveredDaemonRestartResult> => {
      const expected = parseSeveredDaemonIncarnation(args)
      if (!expected) {
        return { status: 'refused', reason: 'unverifiable' }
      }
      return restartSeveredDaemon(expected)
    }
  )

  // The focus-time poll carries macOS attribution and folder-access evidence (STA-3491, STA-7948).
  ipc.handle(
    'pty:management:macTccAttribution',
    async (): Promise<{
      health: MacDaemonTccAttributionHealth
      folderAccessMismatch: DaemonFolderAccessMismatchNotice | null
    }> => {
      // Independent evidence reads must not erase folder-access state when health probing fails.
      const health = await getCurrentDaemonMacTccAttributionHealth().catch(
        (): MacDaemonTccAttributionHealth => 'unknown'
      )
      const identity = readCurrentDaemonIdentity()
      // Returning from System Settings is the opportunity to detect completed repair.
      await refreshDaemonFolderAccessProbe(identity).catch(() => {})
      return { health, folderAccessMismatch: getDaemonFolderAccessMismatch(identity) }
    }
  )

  // Clearing TCC state and prompting require an explicit user action; keep them out of polling.
  if (options.resetFolderAccess) {
    const resetFolderAccess = options.resetFolderAccess
    ipc.handle(
      'pty:management:resetFolderAccess',
      async (): Promise<DaemonFolderAccessResetResult> => {
        try {
          return await resetFolderAccess(readCurrentDaemonIdentity())
        } catch {
          return { outcome: 'unsupported' }
        }
      }
    )
  }

  ipc.handle(
    'pty:management:listSessions',
    async (): Promise<{
      sessions: DaemonSessionInfo[]
      degraded: boolean
      olderHosts: { protocolVersion: number; uptimeMs: number | null }[]
      listingIncomplete: boolean
    }> => {
      const provider = getDaemonProvider()
      const adapters = provider ? getAllDaemonAdapters(provider) : []
      const { sessions, unlistedVersions } = await collectOwnerSessions(adapters)
      const currentVersion = provider ? getCurrentDaemonAdapter(provider).protocolVersion : 0
      const olderHosts = adapters
        .filter((adapter) => adapter.protocolVersion < currentVersion)
        .map((adapter) => {
          const identity = adapter.getDaemonIdentity()
          return {
            protocolVersion: adapter.protocolVersion,
            uptimeMs: identity ? Date.now() - identity.startedAtMs : null
          }
        })
      return {
        sessions,
        degraded: isDaemonDegraded(),
        olderHosts,
        listingIncomplete: unlistedVersions.size > 0
      }
    }
  )

  // Stop sessions across current and legacy adapters while leaving daemon processes alive.
  ipc.handle(
    'pty:management:killAll',
    async (): Promise<{
      killedCount: number
      remainingCount: number
      killedSessionIds: string[]
      listingIncomplete?: boolean
    }> => {
      const { adapters, provenEmpty } = await resolveDaemonAdaptersOrProvenEmpty()
      if (adapters.length === 0 && provenEmpty) {
        return { killedCount: 0, remainingCount: 0, killedSessionIds: [] }
      }
      // Exclude panes respawned after the user requested killAll.
      const { sessions: initial, unlistedVersions } = await collectOwnerSessions(adapters)
      const initialIds = new Set(initial.map((s) => s.sessionId))
      const initialCount = initial.length
      const incomplete = listedEveryGeneration(adapters, unlistedVersions)
        ? {}
        : { listingIncomplete: true }

      if (initialCount === 0) {
        return { killedCount: 0, remainingCount: 0, killedSessionIds: [], ...incomplete }
      }

      const remaining = await stopDaemonSessions(adapters, initial)
      const remainingOriginalIds = new Set(remaining.map((s) => s.sessionId))
      return {
        killedCount: initialCount - remaining.length,
        remainingCount: remaining.length,
        killedSessionIds: [...initialIds].filter(
          (sessionId) => !remainingOriginalIds.has(sessionId)
        ),
        ...incomplete
      }
    }
  )

  ipc.handle(
    'pty:management:killOne',
    async (_event, args: ConfirmedDaemonSession): Promise<{ success: boolean }> => {
      if (typeof args?.sessionId !== 'string' || args.sessionId.length === 0) {
        return { success: false }
      }
      const adapters = getDaemonAdapters()
      const { sessions } = await collectOwnerSessions(adapters)
      const match = sessions.find((s) => isConfirmedSession(s, args))
      if (!match) {
        return { success: false }
      }
      const owner = adapters.find((a) => a.protocolVersion === match.protocolVersion)
      if (!owner) {
        return { success: false }
      }
      try {
        await owner.shutdown(args.sessionId, { immediate: true })
        return { success: true }
      } catch {
        return { success: false }
      }
    }
  )

  ipc.handle(
    'pty:management:killOlderHostSessions',
    async (
      _event,
      args: { sessions: ConfirmedDaemonSession[] }
    ): Promise<{ killedCount: number; remainingCount: number; listingIncomplete?: boolean }> => {
      const provider = getDaemonProvider()
      if (!provider || !Array.isArray(args?.sessions)) {
        return { killedCount: 0, remainingCount: 0 }
      }
      return stopConfirmedOlderHostSessions(
        getAllDaemonAdapters(provider),
        getCurrentDaemonAdapter(provider).protocolVersion,
        args.sessions
      )
    }
  )

  const daemonRestart = createDaemonRestartHandler(options.awaitStartupLaunch)
  ipc.handle('pty:management:restart', daemonRestart.restart)
  ipc.handle('pty:management:confirmSilentRestart', daemonRestart.confirmSilent)
}
