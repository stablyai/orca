import * as restart from '../lifecycle/daemon-restart-state'
import * as host from '../../../startup/quit/host-shutdown-state'
import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import { emitPtyListeners } from './daemon-pty-listener-emission'
import { existsSync } from 'node:fs'
import { getMacDaemonSystemResolverHealth } from '../../health/daemon-health'
import { getMacDaemonTccAttributionHealth } from '../../permissions/daemon-tcc-attribution'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import { isDaemonStaleForCurrentBundle } from '../../launch/daemon-bundle-staleness'
import {
  isDaemonGoneError,
  isUnknownRequestTypeError
} from '../../endpoint/identity/daemon-endpoint-errors'
import { DaemonPtyCheckpointPersistence } from '../checkpointing/daemon-pty-checkpoint-persistence'
import type { DaemonRespawnReason } from './daemon-pty-adapter-options'
import {
  countLiveDaemonSessions,
  type ListSessionsResult
} from '../../protocol/daemon-rpc-contract'
import type { PtyBackgroundStreamEvent } from '../../../providers/pty/events'
import type {
  TerminalLimitStatus,
  TerminalLimitUpdate
} from '../../../../shared/terminal/runtime-policy/terminal-limit-policy'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

export abstract class DaemonPtyDaemonRecovery extends DaemonPtyCheckpointPersistence {
  private crashLoopThrottled = false
  abstract getDaemonIdentity(): DaemonEndpointIdentity | null

  async terminalLimit(update?: TerminalLimitUpdate): Promise<TerminalLimitStatus | null> {
    await this.ensureConnected()
    const identity = this.getDaemonIdentity()
    if (update && identity?.launchNonce !== update.daemonNonce) {
      throw new Error('Terminal host changed. Refresh the setting and try again.')
    }
    try {
      const type = update ? 'setTerminalLimit' : 'terminalLimitStatus'
      const status = await this.client.request<TerminalLimitStatus>(type, update)
      if (
        !identity ||
        this.getDaemonIdentity()?.launchNonce !== identity.launchNonce ||
        status.daemonNonce !== identity.launchNonce
      ) {
        throw new Error('Terminal host changed. Refresh the setting and try again.')
      }
      return status
    } catch (error) {
      if (isUnknownRequestTypeError(error)) {
        return null
      }
      throw error
    }
  }

  // Token reads no longer throw; check absence explicitly after an authenticated disconnect.
  protected isRetiredEndpointTokenMissing(): boolean {
    return this.client.hasObservedAuthenticatedDisconnect() && !existsSync(this.tokenPath)
  }

  protected async withDaemonRetry<T>(fn: () => Promise<T>): Promise<T> {
    await this.awaitHeldConnection()
    try {
      return await fn()
    } catch (err) {
      if (this.isRetiredEndpointTokenMissing()) {
        this.observeAuditFailure(
          'token_missing_after_authenticated_disconnect',
          this.exactDaemonIncarnation,
          ['token_file']
        )
      }
      if (this.respawnAdoptionClosed || !this.respawnFn || !isDaemonGoneError(err)) {
        throw err
      }
      await this.respawnOnce()
      try {
        return await fn()
      } finally {
        // A tombstone can reject retry before connect; release its temporary adoption lease anyway.
        this.releasePendingRespawnAdoptionLease()
      }
    }
  }

  protected reconnectAfterWriteFailure(): void {
    if (this.writeRecoveryPromise || this.writeRecoveryAttempted) {
      return
    }
    if (this.respawnAdoptionClosed || !this.respawnFn || host.isHostShuttingDown()) {
      return
    }
    // Recheck surviving sessions and all fences after each reversible operation settles.
    const pending =
      restart.settledDaemonRestart() ??
      host.pendingHostQuitVeto() ??
      host.pendingHostUninstallValidation()
    const signal = host.getHostDaemonLaunchSignal()
    const finish = (error?: unknown): void => {
      this.writeRecoveryPromise = null
      // A restart or validation may have settled before the respawn rejection arrives.
      if (pending || signal.aborted || error instanceof restart.LocalPtyProviderChangedError) {
        this.writeRecoveryAttempted = false
        if (this.sessionsAwaitingDaemonRecovery.size > 0) {
          this.recoverAfterEndpointLoss()
        }
      } else if (error) {
        console.warn('[daemon] Failed to recover after rejected PTY input:', error)
      }
    }
    if (pending) {
      this.writeRecoveryPromise = pending.then(finish)
      return
    }
    if (host.isHostUninstallFenced()) {
      return
    }
    this.writeRecoveryAttempted = true
    // Notify every pane before clearing active IDs so sibling recovery passes the renderer's liveness gate.
    this.notifyActiveSessionsWriteUnavailable()
    this.writeRecoveryPromise = this.withDaemonRetry(() => this.ensureConnected())
      .finally(() => this.releasePendingRespawnAdoptionLease())
      .then(finish, finish)
  }

  // Reconnect on endpoint loss without waiting for input; only daemon-gone errors permit respawn.
  protected recoverAfterEndpointLoss(): void {
    if (this.activeSessionIds.size > 0) {
      this.reconnectAfterWriteFailure()
    }
  }

  protected notifyActiveSessionsWriteUnavailable(): void {
    // Snapshot IDs before callbacks mutate the set so no sibling misses recovery.
    const ids = [...this.activeSessionIds]
    // A live connection that refused input lost no stream, so only a dropped one is named.
    const lostConnection = this.client.isConnected()
      ? undefined
      : daemonConnectionOrdinal(this.client)
    for (const id of ids) {
      this.sessionsAwaitingDaemonRecovery.add(id)
      this.emitWriteUnavailable({ id, lostConnection })
    }
  }

  protected clearSessionAwaitingDaemonRecovery(sessionId: string): void {
    this.sessionsAwaitingDaemonRecovery.delete(sessionId)
    if (this.sessionsAwaitingDaemonRecovery.size === 0) {
      this.writeRecoveryAttempted = false
    }
  }

  protected async withHistorySpawnLock<T>(
    sessionId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    if (!this.historyManager) {
      return await operation()
    }
    const previous = this.historySpawnLocks.get(sessionId) ?? Promise.resolve()
    const { promise: current, resolve: release } = Promise.withResolvers<void>()
    const tail = previous.then(
      () => current,
      () => current
    )
    this.historySpawnLocks.set(sessionId, tail)
    await previous.catch(() => {})
    try {
      return await operation()
    } finally {
      release()
      if (this.historySpawnLocks.get(sessionId) === tail) {
        this.historySpawnLocks.delete(sessionId)
      }
    }
  }

  protected async replaceIdleDaemon(
    prefix: string,
    respawnMessage: string,
    reason: DaemonRespawnReason,
    liveSuffix = ''
  ): Promise<boolean> {
    const count = this.respawnAdoptionClosed ? null : await this.getDaemonLiveSessionCount()
    if (this.respawnAdoptionClosed) {
      return false
    }
    const live = Math.max(this.activeSessionIds.size, count ?? 0)
    if (count === null || live > 0) {
      const detail =
        count === null
          ? 'live session state could not be verified'
          : `it owns ${live} live session${live === 1 ? '' : 's'}${liveSuffix}`
      console.warn(`${prefix} - preserving daemon because ${detail}`)
      return false
    }
    this.fanoutSyntheticExits(-1)
    await this.respawnOnce(respawnMessage, reason)
    return true
  }

  protected async replaceUnhealthyMacResolverDaemonBeforeNewPty(): Promise<void> {
    const args = [this.socketPath, this.tokenPath, this.protocolVersion] as const
    if (!this.respawnFn || (await getMacDaemonSystemResolverHealth(...args)) !== 'unhealthy') {
      return
    }
    const prefix = '[daemon] macOS system resolver unavailable'
    await this.replaceIdleDaemon(prefix, `${prefix} - respawning daemon`, 'unhealthy_resolver')
  }

  /** Re-checks a stale daemon kept for its sessions until it drains (DaemonPtyPreservedHostLoss). */
  abstract watchStaleBundleDaemon(): void

  /** Replace a stale packaged daemon only after its live sessions drain. */
  protected async replaceStaleBundleDaemonBeforeNewPty(): Promise<void> {
    if (!this.respawnFn || !this.runtimeDir || !this.packagedAppVersion) {
      return
    }
    this.staleBundleReplacementPromise ??= this.replaceStaleBundleDaemonOnce(
      this.runtimeDir,
      this.packagedAppVersion
    ).finally(() => {
      this.staleBundleReplacementPromise = null
    })
    await this.staleBundleReplacementPromise
  }

  protected async replaceStaleBundleDaemonOnce(dir: string, version: string): Promise<void> {
    const args = [dir, this.socketPath, this.tokenPath, version, this.protocolVersion] as const
    if (!(await isDaemonStaleForCurrentBundle(...args))) {
      return
    }
    const prefix = '[daemon] Packaged daemon is stale'
    const msg = `${prefix} - respawning from the current app bundle`
    if (
      !(await this.replaceIdleDaemon(prefix, msg, 'stale_bundle')) &&
      !this.respawnAdoptionClosed
    ) {
      this.watchStaleBundleDaemon()
    }
  }

  /** Replace a TCC-severed daemon only after its live sessions drain. */
  protected async replaceSeveredMacTccDaemonBeforeNewPty(): Promise<void> {
    if (!this.respawnFn || !this.runtimeDir) {
      return
    }
    const args = [this.runtimeDir, this.socketPath, this.tokenPath, this.protocolVersion] as const
    if ((await getMacDaemonTccAttributionHealth(...args)) !== 'severed') {
      return
    }
    const prefix = '[daemon] macOS TCC attribution severed'
    await this.replaceIdleDaemon(
      prefix,
      `${prefix} - respawning daemon under the current app binary`,
      'severed_tcc_attribution',
      '; restart from Manage Sessions when ready'
    )
  }

  protected async getDaemonLiveSessionCount(): Promise<number | null> {
    if (this.respawnAdoptionClosed || this.clientDisconnectedForTeardown) {
      return null
    }
    try {
      await this.client.ensureConnected()
      this.releasePendingRespawnAdoptionLease()
      const result =
        this.clientDisconnectedForTeardown || this.respawnAdoptionClosed
          ? null
          : await this.client.request<ListSessionsResult>('listSessions', undefined)
      if (this.clientDisconnectedForTeardown) {
        this.client.disconnect()
        return null
      }
      return this.respawnAdoptionClosed || !result ? null : countLiveDaemonSessions(result)
    } catch {
      return null
    }
  }

  protected emitBackgroundStreamEvent(payload: PtyBackgroundStreamEvent): void {
    emitPtyListeners(this.backgroundStreamListeners, (listener) => listener(payload))
  }

  private respawnOnce(message?: string, reason?: DaemonRespawnReason): Promise<void> {
    return (this.respawnPromise ??= this.doRespawn(message, reason).finally(() => {
      this.respawnPromise = null
    }))
  }

  protected async doRespawn(
    message = '[daemon] Daemon died — respawning',
    reason: DaemonRespawnReason = 'daemon_died'
  ): Promise<void> {
    if (this.respawnAdoptionClosed) {
      throw new Error('Daemon adapter closed before respawn')
    }
    if (reason !== 'daemon_died' || !this.crashLoopThrottled) {
      try {
        console.warn(message)
      } catch {
        // Broken stderr must never block daemon recovery.
      }
    }
    const settleConnection = this.holdConnectionForRespawn()
    this.releasePendingRespawnAdoptionLease()
    let lease: (() => void) | void
    try {
      lease = await this.respawnFn!(reason)
      this.crashLoopThrottled = false
    } catch (error) {
      this.crashLoopThrottled = error instanceof DaemonCrashLoopError
      await settleConnection(1)
      throw error
    }
    // The check just reached this daemon, so a missed hello means it is slow, not gone.
    await settleConnection(3)
    const release = typeof lease === 'function' ? lease : null
    if (this.respawnAdoptionClosed) {
      release?.()
      throw new Error('Daemon adapter closed during respawn')
    }
    this.releasePendingRespawnAdoptionLease(release)
  }

  protected releasePendingRespawnAdoptionLease(nextRelease: (() => void) | null = null): void {
    const release = this.pendingRespawnAdoptionRelease
    this.pendingRespawnAdoptionRelease = nextRelease
    release?.()
  }
}
