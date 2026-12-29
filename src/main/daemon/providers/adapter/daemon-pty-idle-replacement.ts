import { getMacDaemonSystemResolverHealth } from '../../health/daemon-health'
import { isDaemonStaleForCurrentBundle } from '../../launch/daemon-bundle-staleness'
import { getMacDaemonTccAttributionHealth } from '../../permissions/daemon-tcc-attribution'
import {
  countLiveDaemonSessions,
  type ListSessionsResult
} from '../../protocol/daemon-rpc-contract'
import {
  countRunningDaemonWork,
  daemonRelayOutputCollected
} from '../../protocol/daemon-running-work'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonRespawnReason } from './daemon-pty-adapter-options'
import type { DaemonPtyClosure } from './daemon-pty-closure'
import type { DaemonPtyDaemonRespawn } from './daemon-pty-daemon-respawn'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import type { DaemonPtySessionExits } from './daemon-pty-session-exits'
import { StaleBundleRecheck } from './stale-bundle-recheck'

type IdleReplacementParts = {
  client: Pick<
    DaemonClient,
    'disconnect' | 'ensureConnected' | 'protocolVersion' | 'request' | 'socketPath' | 'tokenPath'
  >
  closure: Pick<DaemonPtyClosure, 'adoptionClosed' | 'clientDisconnected'>
  respawn: Pick<
    DaemonPtyDaemonRespawn,
    'canRespawn' | 'releasePendingRespawnAdoptionLease' | 'respawnOnce'
  >
  exits: Pick<DaemonPtySessionExits, 'fanoutSyntheticExits'>
  sessions: Pick<DaemonPtySessions, 'active'>
  runtimeDir: string | null
  packagedAppVersion: string | null
}

/** Replaces a daemon that is running but unfit, once it owns no live session. */
export class DaemonPtyIdleReplacement {
  private staleBundleReplacementPromise: Promise<void> | null = null
  private readonly staleBundleRecheck = new StaleBundleRecheck()

  constructor(private readonly parts: IdleReplacementParts) {}

  stopWatching(): void {
    this.staleBundleRecheck.cancel()
  }

  /** Starts re-checking a daemon kept at launch: a stale one is replaced once it drains. */
  watchStaleBundleDaemon(): void {
    if (
      !this.parts.respawn.canRespawn ||
      !this.parts.runtimeDir ||
      !this.parts.packagedAppVersion
    ) {
      return
    }
    this.staleBundleRecheck.schedule(() => {
      if (!this.parts.closure.adoptionClosed) {
        this.replaceStaleBundleDaemonBeforeNewPty().catch((error: unknown) => {
          console.warn('[daemon] Stale daemon recheck failed:', error)
          if (!this.parts.closure.adoptionClosed) {
            this.watchStaleBundleDaemon()
          }
        })
      }
    })
  }

  async replaceUnhealthyMacResolverDaemonBeforeNewPty(): Promise<void> {
    const args = [
      this.parts.client.socketPath,
      this.parts.client.tokenPath,
      this.parts.client.protocolVersion
    ] as const
    if (
      !this.parts.respawn.canRespawn ||
      (await getMacDaemonSystemResolverHealth(...args)) !== 'unhealthy'
    ) {
      return
    }
    const prefix = '[daemon] macOS system resolver unavailable'
    await this.replaceIdleDaemon(prefix, `${prefix} - respawning daemon`, 'unhealthy_resolver')
  }

  /** Replace a stale packaged daemon only after its live sessions drain. */
  async replaceStaleBundleDaemonBeforeNewPty(): Promise<void> {
    if (
      !this.parts.respawn.canRespawn ||
      !this.parts.runtimeDir ||
      !this.parts.packagedAppVersion
    ) {
      return
    }
    this.staleBundleReplacementPromise ??= this.replaceStaleBundleDaemonOnce(
      this.parts.runtimeDir,
      this.parts.packagedAppVersion
    ).finally(() => {
      this.staleBundleReplacementPromise = null
    })
    await this.staleBundleReplacementPromise
  }

  private async replaceStaleBundleDaemonOnce(dir: string, version: string): Promise<void> {
    const args = [
      dir,
      this.parts.client.socketPath,
      this.parts.client.tokenPath,
      version,
      this.parts.client.protocolVersion
    ] as const
    if (!(await isDaemonStaleForCurrentBundle(...args))) {
      return
    }
    const prefix = '[daemon] Packaged daemon is stale'
    const msg = `${prefix} - respawning from the current app bundle`
    await this.replaceIdleDaemon(prefix, msg, 'stale_bundle')
    // Also after a respawn: the launch may have kept the stale daemon. A fresh one ends the watch at
    // its next check.
    if (!this.parts.closure.adoptionClosed) {
      this.watchStaleBundleDaemon()
    }
  }

  /** Replace a TCC-severed daemon only after its live sessions drain. */
  async replaceSeveredMacTccDaemonBeforeNewPty(): Promise<void> {
    if (!this.parts.respawn.canRespawn || !this.parts.runtimeDir) {
      return
    }
    const args = [
      this.parts.runtimeDir,
      this.parts.client.socketPath,
      this.parts.client.tokenPath,
      this.parts.client.protocolVersion
    ] as const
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

  /** Replace a daemon that cannot start terminals only after its live sessions drain. */
  async replaceIdleDaemonForFreshSpawns(): Promise<boolean> {
    if (!this.parts.respawn.canRespawn) {
      return false
    }
    const prefix = '[daemon] Daemon cannot start terminals'
    return this.replaceIdleDaemon(prefix, `${prefix} - respawning daemon`, 'failed_health_check')
  }

  private async replaceIdleDaemon(
    prefix: string,
    respawnMessage: string,
    reason: DaemonRespawnReason,
    liveSuffix = ''
  ): Promise<boolean> {
    // A stale bundle daemon holding only ended agents must be replaced: its old code never settles
    // them (#57828). Output no app has collected yet still keeps it.
    const count = this.parts.closure.adoptionClosed
      ? null
      : await this.getDaemonLiveSessionCount(reason === 'stale_bundle')
    if (this.parts.closure.adoptionClosed) {
      return false
    }
    const live = Math.max(this.parts.sessions.active.size, count ?? 0)
    if (count === null || live > 0) {
      const detail =
        count === null
          ? 'live session state could not be verified'
          : `it owns ${live} live session${live === 1 ? '' : 's'}${liveSuffix}`
      console.warn(`${prefix} - preserving daemon because ${detail}`)
      return false
    }
    this.parts.exits.fanoutSyntheticExits(-1)
    await this.parts.respawn.respawnOnce(respawnMessage, reason)
    return true
  }

  private async getDaemonLiveSessionCount(runningOnly = false): Promise<number | null> {
    if (this.parts.closure.adoptionClosed || this.parts.closure.clientDisconnected) {
      return null
    }
    try {
      await this.parts.client.ensureConnected()
      this.parts.respawn.releasePendingRespawnAdoptionLease()
      const result =
        this.parts.closure.clientDisconnected || this.parts.closure.adoptionClosed
          ? null
          : await this.parts.client.request<ListSessionsResult>('listSessions', undefined)
      const collected =
        !runningOnly ||
        !result ||
        countRunningDaemonWork(result) !== 0 ||
        (await daemonRelayOutputCollected(this.parts.client, result))
      if (this.parts.closure.clientDisconnected) {
        this.parts.client.disconnect()
        return null
      }
      return this.parts.closure.adoptionClosed || !result || !collected
        ? null
        : (runningOnly ? countRunningDaemonWork : countLiveDaemonSessions)(result)
    } catch {
      return null
    }
  }
}
