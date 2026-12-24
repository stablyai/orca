import type {
  EmulatorActiveSession,
  EmulatorBackendKind,
  EmulatorSessionInfo
} from './emulator-types'
import type { EmulatorSessionState } from './emulator-bridge-types'
import type { EmulatorBackend } from './backends/emulator-backend'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { EmulatorError } from './emulator-errors'
import { deriveAvccUrlFromStreamUrl, deriveAxUrlFromStreamUrl } from './serve-sim-detached-session'

const DEVICE_LISTING_BUDGET_MS = 5_000

type CensusBackendForKind = (
  kind: EmulatorBackendKind
) => Pick<EmulatorBackend, 'listRunningDeviceIds' | 'stopHelperForDevice'> | null

export class EmulatorSessionRegistry {
  private readonly activeByWorktree = new Map<string, string>()
  private readonly sessions = new Map<string, EmulatorSessionState>()

  registerActive(
    worktreeId: string,
    info: EmulatorSessionInfo,
    options: { managed?: boolean; backend?: EmulatorBackendKind } = {}
  ): void {
    const key = info.deviceUdid
    this.sessions.set(key, {
      deviceUdid: info.deviceUdid,
      wsUrl: info.wsUrl,
      streamUrl: info.streamUrl,
      axUrl: info.axUrl,
      pid: info.helperPid,
      managed: options.managed === true,
      initialized: true,
      // Preserve iOS defaults for callers predating multiple backends.
      backend: info.backend ?? options.backend ?? 'ios',
      streamCodec: info.streamCodec ?? 'mjpeg'
    })
    this.activeByWorktree.set(worktreeId, key)
  }

  unregisterWorktree(worktreeId: string): void {
    this.activeByWorktree.delete(worktreeId)
  }

  getActiveForWorktree(worktreeId?: string): EmulatorSessionInfo | null {
    if (!worktreeId) {
      return null
    }
    const key = this.activeByWorktree.get(worktreeId)
    if (!key) {
      return null
    }
    const session = this.sessions.get(key)
    return session ? toSessionInfo(session) : null
  }

  getActiveSessionKey(worktreeId: string): string | null {
    return this.activeByWorktree.get(worktreeId) ?? null
  }

  getSession(key: string): EmulatorSessionState | undefined {
    return this.sessions.get(key)
  }

  getIosVideoStreamUrl(key: string): string | null {
    const session = this.sessions.get(key)
    return session?.backend === 'ios'
      ? (deriveAvccUrlFromStreamUrl(session.streamUrl) ?? null)
      : null
  }

  resolveIosAxUrl(udid: string, worktreeId?: string): string | undefined {
    // Explicit device reads must work without an active workspace attachment.
    const session =
      (worktreeId ? this.getActiveForWorktree(worktreeId) : null) ?? this.sessions.get(udid)
    if (worktreeId && session && session.deviceUdid !== udid) {
      throw new EmulatorError(
        'emulator_no_active',
        `iOS simulator ${udid} is not active for this worktree (active: ${session.deviceUdid}); attach the requested simulator first.`
      )
    }
    // Older registered sessions may lack the AX URL derived for fresh sessions.
    return session?.axUrl ?? deriveAxUrlFromStreamUrl(session?.streamUrl)
  }

  toSessionInfo(session: EmulatorSessionState): EmulatorSessionInfo {
    return toSessionInfo(session)
  }

  hasActiveWorktreeForSession(key: string, exceptWorktreeId?: string): boolean {
    return [...this.activeByWorktree].some(
      ([worktreeId, activeKey]) => activeKey === key && worktreeId !== exceptWorktreeId
    )
  }

  /** One row per worktree's live session; a shared device appears once per worktree. */
  async listLiveActive(
    worktreeId: string | undefined,
    backendForKind: CensusBackendForKind
  ): Promise<EmulatorActiveSession[]> {
    await this.pruneGoneManagedSessions(backendForKind)
    const rows: EmulatorActiveSession[] = []
    for (const [activeWorktreeId, key] of this.activeByWorktree) {
      const session = this.sessions.get(key)
      if (session && (!worktreeId || activeWorktreeId === worktreeId)) {
        rows.push({
          worktreeId: activeWorktreeId,
          backend: session.backend,
          ...toSessionInfo(session)
        })
      }
    }
    return rows
  }

  listSessions(): EmulatorSessionState[] {
    return [...this.sessions.values()]
  }

  /** Returns the worktrees whose active session it ended. */
  clearSessionAndWorktrees(key: string): string[] {
    this.sessions.delete(key)
    const cleared: string[] = []
    for (const [worktreeId, activeKey] of this.activeByWorktree.entries()) {
      if (activeKey === key) {
        this.activeByWorktree.delete(worktreeId)
        cleared.push(worktreeId)
      }
    }
    return cleared
  }

  /** Drop managed records whose device stopped outside Orca; true while any managed device still runs. */
  async pruneGoneManagedSessions(backendForKind: CensusBackendForKind): Promise<boolean> {
    const managed = this.listSessions().filter((session) => session.managed)
    let live = false
    for (const kind of new Set(managed.map((session) => session.backend))) {
      const backend = backendForKind(kind)
      const census = backend?.listRunningDeviceIds?.()
      // A backend without a census, or one that failed or timed out, proves nothing; keep its records.
      const running = census ? await withTimeout(census, DEVICE_LISTING_BUDGET_MS, null) : null
      for (const session of managed.filter((candidate) => candidate.backend === kind)) {
        // A reattach during the census replaced this record; the census predates it.
        const replaced = this.sessions.get(session.deviceUdid) !== session
        if (running === null || replaced || running.includes(session.deviceUdid)) {
          live = live || this.sessions.has(session.deviceUdid)
        } else {
          this.clearSessionAndWorktrees(session.deviceUdid)
          void backend?.stopHelperForDevice(session.deviceUdid).catch(() => {})
        }
      }
    }
    return live
  }

  async destroyAll(
    backendForKind: (kind: EmulatorBackendKind) => EmulatorBackend | null
  ): Promise<void> {
    await Promise.allSettled(
      this.listSessions().map(async (session) => {
        const backend = backendForKind(session.backend)
        if (!session.managed) {
          await backend?.restoreHardwareKeyboardLayout?.(session.deviceUdid)
          return
        }
        await backend
          ?.stopHelperForDevice(session.deviceUdid, { helperPid: session.pid })
          .catch(() => {})
        await backend
          ?.shutdownDevice(session.deviceUdid, { onlyIfBootedByOrca: true })
          .catch(() => {})
      })
    )
    this.clear()
  }

  clear(): void {
    this.sessions.clear()
    this.activeByWorktree.clear()
  }
}

function toSessionInfo(session: EmulatorSessionState): EmulatorSessionInfo {
  return {
    deviceUdid: session.deviceUdid,
    wsUrl: session.wsUrl,
    streamUrl: session.streamUrl,
    axUrl: session.axUrl,
    helperPid: session.pid,
    streamCodec: session.streamCodec,
    backend: session.backend
  }
}
