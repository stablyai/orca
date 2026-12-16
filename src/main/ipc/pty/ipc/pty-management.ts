import { ipcMain } from 'electron'
import { DegradedDaemonPtyProvider } from '../../../daemon/providers/routing/degraded-daemon-pty-provider'
import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import {
  getCurrentDaemonMacTccAttributionHealth,
  getDaemonProvider,
  hasDeferredDaemonInitFailed,
  isDeferredDaemonProvenEmpty
} from '../../../daemon/providers/lifecycle/daemon-provider-state'
import { restartDaemon } from '../../../daemon/providers/lifecycle/daemon-provider-restart'
import {
  parseSeveredDaemonIncarnation,
  readSeveredDaemonStatus,
  restartSeveredDaemon,
  type SeveredDaemonRestartResult
} from '../../../daemon/providers/lifecycle/daemon-host-image-state'
import {
  getAllDaemonAdapters,
  getCurrentDaemonAdapter
} from '../../../daemon/providers/lifecycle/daemon-provider-routing'
import { isHoldingForNewerProtocolDaemon } from '../../../daemon/providers/routing/daemon-newer-protocol-hold'
import {
  getDaemonFolderAccessMismatch,
  refreshDaemonFolderAccessProbe,
  type DaemonFolderAccessMismatchNotice
} from '../../../daemon/permissions/daemon-folder-access-mismatch'
import {
  resetFolderAccessForDaemon,
  type DaemonFolderAccessResetResult
} from '../../../daemon/permissions/daemon-folder-access-reset'
import type { MacDaemonTccAttributionHealth } from '../../../daemon/permissions/daemon-tcc-attribution'
import type { DaemonEndpointIdentity } from '../../../daemon/protocol/daemon-hello-protocol'
import { sameEndpointIdentity } from '../../../daemon/endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonSessionInfo } from '../../../daemon/protocol/daemon-session-info'
import type { DaemonAsyncIoStatus } from '../../../../shared/terminal/daemon/daemon-async-io-health'
import { isTeammatePty } from '../../../runtime/terminal/records/pty-audience'

// Poll beyond the daemon's 5s SIGTERM-to-SIGKILL ladder to avoid false refusal reports.
// A window, not an attempt count: a wedged generation fails each listing only after the request timeout.
const POLL_WINDOW_MS = 6_500
const POLL_INTERVAL_MS = 100

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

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

// A generation that failed to list may still own sessions, so its silence is not "none".
async function listSessionsOfEveryAdapter(
  adapters: DaemonPtyAdapter[]
): Promise<{ sessions: DaemonSessionInfo[]; unlistedVersions: Set<number> }> {
  const results = await Promise.allSettled(
    adapters.map(async (adapter) => {
      const sessions = await adapter.listSessions()
      return sessions.map<DaemonSessionInfo>((s) => ({
        ...s,
        protocolVersion: adapter.protocolVersion
      }))
    })
  )
  return {
    sessions: results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])),
    unlistedVersions: new Set(
      adapters
        .filter((_, index) => results[index].status === 'rejected')
        .map((adapter) => adapter.protocolVersion)
    )
  }
}

// With no adapter (failed startup) or a held newer-build daemon, unlisted sessions can survive.
function listedEveryGeneration(
  adapters: DaemonPtyAdapter[],
  unlistedVersions: Set<number>
): boolean {
  return adapters.length > 0 && unlistedVersions.size === 0 && !isHoldingForNewerProtocolDaemon()
}

// The owner manages their own sessions; a teammate's own terminals are not theirs to list or kill.
async function collectOwnerSessions(
  adapters: DaemonPtyAdapter[]
): Promise<{ sessions: DaemonSessionInfo[]; unlistedVersions: Set<number> }> {
  const listed = await listSessionsOfEveryAdapter(adapters)
  return { ...listed, sessions: listed.sessions.filter((s) => !isTeammatePty(s.sessionId)) }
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
  return !isHoldingForNewerProtocolDaemon() && (Boolean(getDaemonProvider()) || provenEmpty)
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

export function registerDaemonManagementHandlers(
  ipc: Pick<typeof ipcMain, 'handle'> = ipcMain
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('pty:management:listSessions')
    ipcMain.removeHandler('pty:management:killAll')
    ipcMain.removeHandler('pty:management:killOne')
    ipcMain.removeHandler('pty:management:restart')
    ipcMain.removeHandler('pty:management:macTccAttribution')
    ipcMain.removeHandler('pty:management:resetFolderAccess')
    ipcMain.removeHandler('pty:management:severedDaemon')
    ipcMain.removeHandler('pty:management:restartSeveredDaemon')
    ipcMain.removeHandler('pty:management:asyncIoHealth')
  }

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
  ipc.handle(
    'pty:management:resetFolderAccess',
    async (): Promise<DaemonFolderAccessResetResult> => {
      try {
        return await resetFolderAccessForDaemon(readCurrentDaemonIdentity())
      } catch {
        return { outcome: 'unsupported' }
      }
    }
  )

  ipc.handle(
    'pty:management:listSessions',
    async (): Promise<{ sessions: DaemonSessionInfo[]; degraded: boolean }> => {
      const { sessions } = await collectOwnerSessions(getDaemonAdapters())
      return { sessions, degraded: isDaemonDegraded() }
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

      // Each session owns its kill ladder; one rejection must not abort the others.
      await Promise.allSettled(
        initial.map(async (session) => {
          // Current and legacy protocol versions must remain distinct to route to the owning adapter.
          const owner = adapters.find((a) => a.protocolVersion === session.protocolVersion)
          if (!owner) {
            return
          }
          // Legacy/future adapters may use immediate; stuck sessions are reported by remainingCount.
          await owner.shutdown(session.sessionId, { immediate: true }).catch(() => {})
        })
      )

      let remainingOriginalIds = initialIds
      const pollDeadline = Date.now() + POLL_WINDOW_MS
      while (Date.now() < pollDeadline) {
        await sleep(POLL_INTERVAL_MS)
        const polled = await listSessionsOfEveryAdapter(adapters)
        const listedIds = new Set(polled.sessions.map((session) => session.sessionId))
        // Per generation: an answer proves its own sessions' state; a failed one keeps the last confirmed state.
        remainingOriginalIds = new Set(
          initial
            .filter(
              (session) =>
                remainingOriginalIds.has(session.sessionId) &&
                (polled.unlistedVersions.has(session.protocolVersion) ||
                  listedIds.has(session.sessionId))
            )
            .map((session) => session.sessionId)
        )
        if (remainingOriginalIds.size === 0) {
          break
        }
      }

      const remainingOriginalCount = remainingOriginalIds.size
      const killedCount = initialCount - remainingOriginalCount
      return {
        killedCount,
        remainingCount: remainingOriginalCount,
        killedSessionIds: [...initialIds].filter(
          (sessionId) => !remainingOriginalIds.has(sessionId)
        ),
        ...incomplete
      }
    }
  )

  ipc.handle(
    'pty:management:killOne',
    async (_event, args: { sessionId: string }): Promise<{ success: boolean }> => {
      if (typeof args?.sessionId !== 'string' || args.sessionId.length === 0) {
        return { success: false }
      }
      const adapters = getDaemonAdapters()
      const { sessions } = await collectOwnerSessions(adapters)
      const match = sessions.find((s) => s.sessionId === args.sessionId)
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

  ipc.handle('pty:management:restart', async (_event, confirmedNonce?: string) => {
    try {
      const confirmedDaemon = confirmedNonce === undefined ? undefined : readCurrentDaemonIdentity()
      if (confirmedNonce !== undefined && confirmedDaemon?.launchNonce !== confirmedNonce) {
        return { success: false }
      }
      const { adopted } = await restartDaemon({ confirmedDaemon: confirmedDaemon ?? undefined })
      return adopted ? { success: false, adoptedNonce: adopted.launchNonce } : { success: true }
    } catch (err) {
      console.error('[pty:management] restart failed', err)
      return { success: false }
    }
  })
}
