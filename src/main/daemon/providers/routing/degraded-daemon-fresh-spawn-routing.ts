import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  ColdRestorePayloadCache,
  coldRestorePayloadFromInfo
} from '../../history/restoration/cold-restore-payload-cache'
import { HistoryReader } from '../../history/restoration/history-reader'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { shutdownRoutedDegradedSession } from './daemon-routed-session-shutdown'

export const DEGRADED_DAEMON_RECOVERY_RETRY_MS = 30_000

export type DaemonSpawnProbeVerdict = 'healthy' | 'cannot-spawn' | 'unreachable'

export class DegradedDaemonFreshSpawnRouter {
  private target: IPtyProvider
  private recovery: Promise<boolean> | null = null
  private retryAfterMs = 0
  private readonly fallbackColdRestores = new ColdRestorePayloadCache()

  private readonly current: DaemonPtyAdapter
  private readonly fallback: IPtyProvider
  private readonly probeCurrent: (() => Promise<DaemonSpawnProbeVerdict>) | null
  private readonly historyPath?: string

  constructor(
    opts: {
      current: DaemonPtyAdapter
      fallback: IPtyProvider
      initiallyDaemonBacked?: boolean
      probeCurrentDaemonSpawn?: () => Promise<DaemonSpawnProbeVerdict>
      historyPath?: string
    },
    private readonly sessionProviders: Map<string, IPtyProvider>
  ) {
    this.current = opts.current
    this.fallback = opts.fallback
    this.probeCurrent = opts.probeCurrentDaemonSpawn ?? null
    this.historyPath = opts.historyPath
    this.target = opts.initiallyDaemonBacked ? opts.current : opts.fallback
  }

  get routesToFallback(): true | undefined {
    return this.target === this.fallback ? true : undefined
  }

  supportsGitGuardHost(sessionId?: string): boolean {
    const provider = (sessionId ? this.sessionProviders.get(sessionId) : undefined) ?? this.target
    return provider.supportsGitCredentialGuardHost?.(sessionId) === true
  }

  canProvideSnapshot(sessionId: string): boolean {
    return (
      this.sessionProviders.get(sessionId)?.canProvideAuthoritativeBufferSnapshot?.(sessionId) ===
      true
    )
  }

  routeToCurrentDaemon(): void {
    this.target = this.current
  }

  async recover(): Promise<boolean> {
    if (this.target === this.current) {
      return true
    }
    const probeCurrent = this.probeCurrent
    if (!probeCurrent) {
      return false
    }
    if (Date.now() < this.retryAfterMs) {
      return false
    }
    if (this.recovery) {
      return this.recovery
    }
    const recovery = probeCurrent()
      .then(
        async (verdict) =>
          verdict === 'healthy' ||
          // Counting sessions on an unreachable daemon would stall fallback terminals.
          (verdict === 'cannot-spawn' &&
            (await this.current.replaceIdleDaemonForFreshSpawns()) &&
            (await probeCurrent()) === 'healthy')
      )
      .catch(() => false)
      .then((healthy) => {
        if (healthy) {
          this.routeToCurrentDaemon()
          console.info('[daemon] PTY spawn health recovered; fresh terminals are daemon-backed')
        } else {
          this.retryAfterMs = Date.now() + DEGRADED_DAEMON_RECOVERY_RETRY_MS
        }
        return healthy
      })
      .finally(() => {
        if (this.recovery === recovery) {
          this.recovery = null
        }
      })
    this.recovery = recovery
    return recovery
  }

  async spawn(opts: PtySpawnOptions): Promise<PtySpawnResult> {
    const mapped = opts.sessionId ? this.sessionProviders.get(opts.sessionId) : undefined
    // An in-flight local spawn can publish its id after the reconnect inventory was read.
    const target =
      mapped ??
      (opts.sessionId && this.fallback.hasPty?.(opts.sessionId) ? this.fallback : this.target)
    const result = await target.spawn(opts)
    if (!result.exitedBeforeSpawnReply) {
      this.sessionProviders.set(result.id, target)
    }
    return result
  }

  /** Attach restorable daemon history as `coldRestore` for fallback spawns until acknowledged. */
  async decorateFallbackSpawn(
    opts: PtySpawnOptions,
    result: PtySpawnResult
  ): Promise<PtySpawnResult> {
    if (
      result.exitedBeforeSpawnReply ||
      result.coldRestore ||
      this.sessionProviders.get(result.id) !== this.fallback
    ) {
      return result
    }
    const cached = this.fallbackColdRestores.get(result.id)
    if (cached) {
      return { ...result, coldRestore: cached }
    }
    if (opts.attachOnly || result.isReattach || opts.isNewSession || !opts.sessionId) {
      return result
    }
    try {
      const historyDir =
        this.historyPath ?? join(getAppEnvironment().getPath('userData'), 'terminal-history')
      const reader = new HistoryReader(historyDir)
      if ((await reader.probeRestorableHistoryAsync(result.id)).status === 'none') {
        return result
      }
      const restoreInfo = await reader.detectColdRestore(result.id)
      const coldRestore = restoreInfo ? coldRestorePayloadFromInfo(restoreInfo) : null
      if (!coldRestore) {
        return result
      }
      this.fallbackColdRestores.set(result.id, coldRestore)
      return { ...result, coldRestore }
    } catch {
      return result
    }
  }

  shutdown(
    id: string,
    opts: Parameters<IPtyProvider['shutdown']>[1],
    provider: IPtyProvider
  ): ReturnType<IPtyProvider['shutdown']> {
    if (!opts.keepHistory) {
      this.fallbackColdRestores.delete(id)
    }
    return shutdownRoutedDegradedSession(id, opts, provider, this.sessionProviders)
  }

  clearFallbackColdRestore = (id: string): boolean => this.fallbackColdRestores.delete(id)
  clearAllFallbackColdRestores = (): void => this.fallbackColdRestores.clear()
}
