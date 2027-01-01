import { chmodSync, unlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import type { DaemonFileLog } from '../../observability/daemon-file-log'
import {
  DaemonEndpointUnavailableError,
  getDaemonSocketBindPath,
  publishDaemonEndpoint,
  readDaemonEndpointOwnershipState,
  type DaemonEndpointOwnershipState,
  type DaemonSocketIdentity
} from './daemon-endpoint-ownership'
import { probeSocketConnect } from './daemon-endpoint-probe'
import { recordUnixSocketBindRefusal } from './unix-socket-bind-fallback'
import { unlinkOwnedDaemonPidFile, unlinkOwnedDaemonTokenFile } from '../../launch/daemon-spawner'

type DaemonEndpointLifecycleOptions = {
  socketPath: string
  tokenPath: string
  pidPath: string | null
  launchNonce: string | null
  token: string
  publishEndpointOwnership: (targetPidPath?: string) => void
  log: DaemonFileLog
  isServing: () => boolean
  onOwnershipLost: () => void
}

export class DaemonEndpointLifecycle {
  private static readonly OWNERSHIP_POLL_MS = 30 * 1000
  private static readonly LOSS_CONFIRMATIONS = 2
  private ownedSocketIdentity: DaemonSocketIdentity | null = null
  private ownedArtifactsPublished = false
  private ownershipTimer: ReturnType<typeof setInterval> | null = null
  private ownershipLossStreak = 0
  private ownershipLost = false

  constructor(private readonly options: DaemonEndpointLifecycleOptions) {}

  get tokenPath(): string {
    return this.options.tokenPath
  }

  isPublishedAt(params: { socketPath: string; tokenPath: string; pidPath?: string }): boolean {
    return (
      this.ownedArtifactsPublished &&
      this.options.socketPath === params.socketPath &&
      this.options.tokenPath === params.tokenPath &&
      (params.pidPath === undefined || this.options.pidPath === (params.pidPath || null))
    )
  }

  rebindTarget(params: { socketPath: string; tokenPath: string; pidPath?: string }): {
    cleanupOldArtifacts: () => Promise<void>
    restorePrevious: () => void
  } {
    const prev = {
      socketPath: this.options.socketPath,
      tokenPath: this.options.tokenPath,
      pidPath: this.options.pidPath,
      ownedSocketIdentity: this.ownedSocketIdentity,
      ownedArtifactsPublished: this.ownedArtifactsPublished,
      ownershipLost: this.ownershipLost,
      ownershipLossStreak: this.ownershipLossStreak
    }
    this.stopOwnershipWatch()
    this.options.socketPath = params.socketPath
    this.options.tokenPath = params.tokenPath
    if (params.pidPath !== undefined) {
      this.options.pidPath = params.pidPath || null
    }
    this.ownedSocketIdentity = null
    this.ownedArtifactsPublished = false
    this.ownershipLost = false
    this.ownershipLossStreak = 0
    return {
      // Finished before the rebind is answered: a successor may publish its own files there next.
      cleanupOldArtifacts: async () => {
        const old = [
          prev.tokenPath === this.options.tokenPath ? null : prev.tokenPath,
          prev.pidPath === this.options.pidPath ? null : prev.pidPath
        ]
        await Promise.all(
          old
            .filter((path) => path !== null)
            .map((path) => rm(path, { force: true }).catch(() => {}))
        )
      },
      restorePrevious: () => {
        this.options.socketPath = prev.socketPath
        this.options.tokenPath = prev.tokenPath
        this.options.pidPath = prev.pidPath
        this.ownedSocketIdentity = prev.ownedSocketIdentity
        this.ownedArtifactsPublished = prev.ownedArtifactsPublished
        this.ownershipLost = prev.ownershipLost
        this.ownershipLossStreak = prev.ownershipLossStreak
        this.startOwnershipWatch()
      }
    }
  }

  bindPath(): string {
    return process.platform === 'win32'
      ? this.options.socketPath
      : getDaemonSocketBindPath(this.options.socketPath)
  }

  recordBindError(error: unknown): Promise<void> {
    return recordUnixSocketBindRefusal(this.options.socketPath, error)
  }

  secureBindPath(bindPath: string): void {
    try {
      chmodSync(bindPath, 0o600)
    } catch {
      // Best-effort on platforms that support it.
    }
  }

  abandonBindPath(bindPath: string): void {
    if (process.platform === 'win32') {
      return
    }
    try {
      unlinkSync(bindPath)
    } catch {
      // Already consumed by publication, or never created.
    }
  }

  async publish(bindPath: string, options?: { isCancelled?: () => boolean }): Promise<void> {
    const { socketPath, tokenPath, pidPath, launchNonce, token } = this.options
    const outcome = await publishDaemonEndpoint(bindPath, socketPath, probeSocketConnect)
    if (options?.isCancelled?.()) {
      this.abandonBindPath(bindPath)
      return
    }
    if (outcome.status !== 'published') {
      this.options.log.log('endpoint-publish-declined', { reason: outcome.status })
      console.warn(`[daemon] Endpoint unavailable at startup: reason=${outcome.status}`)
      throw new DaemonEndpointUnavailableError(outcome.status)
    }
    this.ownedSocketIdentity = outcome.identity
    let publishedOwnership = false
    try {
      this.options.publishEndpointOwnership(pidPath ?? undefined)
      publishedOwnership = true
      writeFileSync(tokenPath, token, { mode: 0o600 })
      this.ownedArtifactsPublished = true
    } catch (error) {
      if (publishedOwnership && pidPath && launchNonce) {
        unlinkOwnedDaemonPidFile(pidPath, process.pid, launchNonce)
      }
      this.ownedSocketIdentity = null
      this.ownedArtifactsPublished = false
      throw error
    }
  }

  unlinkOwnedArtifacts(): void {
    if (!this.ownedArtifactsPublished) {
      this.ownedSocketIdentity = null
      return
    }
    this.ownedArtifactsPublished = false
    unlinkOwnedDaemonTokenFile(this.options.tokenPath, this.options.token)
    if (this.options.pidPath && this.options.launchNonce) {
      unlinkOwnedDaemonPidFile(this.options.pidPath, process.pid, this.options.launchNonce)
    }
    // The canonical endpoint stays: removing it could delete a replacement's name.
    this.ownedSocketIdentity = null
  }

  stopOwnershipWatch(): void {
    if (this.ownershipTimer === null) {
      return
    }
    clearInterval(this.ownershipTimer)
    this.ownershipTimer = null
  }

  hasLostOwnership(): boolean {
    if (this.ownershipLost) {
      return true
    }
    return this.observeOwnership() === 'lost'
  }

  get lost(): boolean {
    return this.ownershipLost
  }

  requestRetirementForLoss(): void {
    const alreadyLost = this.ownershipLost
    this.ownershipLost = true
    this.ownedSocketIdentity = null
    if (!alreadyLost) {
      this.options.log.log('endpoint-ownership-lost', {
        socketPath: this.options.socketPath
      })
      console.warn(
        '[daemon] Endpoint ownership lost to another daemon — retiring once existing sessions end'
      )
    }
    this.stopOwnershipWatch()
    this.options.onOwnershipLost()
  }

  startOwnershipWatch(): void {
    if (process.platform === 'win32' || !this.ownedSocketIdentity) {
      return
    }
    this.ownershipTimer = setInterval(
      () => this.checkOwnership(),
      DaemonEndpointLifecycle.OWNERSHIP_POLL_MS
    )
    this.ownershipTimer.unref()
  }

  private checkOwnership(): void {
    if (process.platform === 'win32' || !this.ownedSocketIdentity) {
      return
    }
    if (this.observeOwnership() !== 'lost') {
      return
    }
    this.ownershipLossStreak++
    if (this.ownershipLossStreak >= DaemonEndpointLifecycle.LOSS_CONFIRMATIONS) {
      this.requestRetirementForLoss()
    }
  }

  private observeOwnership(): DaemonEndpointOwnershipState {
    if (process.platform === 'win32' || !this.ownedSocketIdentity || !this.options.isServing()) {
      return 'indeterminate'
    }
    const state = readDaemonEndpointOwnershipState(
      this.options.socketPath,
      this.ownedSocketIdentity
    )
    if (state !== 'lost') {
      this.ownershipLossStreak = 0
    }
    return state
  }
}
