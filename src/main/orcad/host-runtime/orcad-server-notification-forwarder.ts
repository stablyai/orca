import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { sharedHostKey } from '#shared/remote-runtime/pairing/shared-host-keys'
import { pairedTeammateViewHost } from '#shared/remote-runtime/pairing/paired-teammate-views'
import { unrefTimer } from '#shared/timers/unref-timer'
import { watchRuntimeEnvironmentRegistry } from '../../runtime/environments/catalog/runtime-environment-preference'
import type { ForwardedServerNotificationTarget } from '../../runtime/push/notifications/forwarded-server-notification'
import { livePushTargets } from '../../runtime/push/push-target-registry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  environmentPairingKey,
  SavedServerNotificationStream
} from './saved-server-notification-stream'

const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 60_000
const MAX_TIMEOUT_MS = 2_147_483_647

type ForwarderOptions = {
  userDataPath: string
  mobileNotifications: ForwardedServerNotificationTarget
  registry: Pick<DeviceRegistry, 'listDevices' | 'onPushRegistrationsChanged'>
  selfPublicKeyB64: string | null
}

function isForwardableSavedServer(
  environment: KnownRuntimeEnvironment,
  selfPublicKeyB64: string | null
): boolean {
  if (sharedHostKey(environment.id) || pairedTeammateViewHost(environment.id)) {
    return false
  }
  if (classifyRuntimeEnvironmentHost(environment).kind === 'wsl') {
    return false
  }
  const connection = getPreferredPairedRuntimeConnection(environment)
  if (selfPublicKeyB64 && connection.hostPublicKeyB64 === selfPublicKeyB64) {
    return false
  }
  return true
}

/**
 * Subscribes a headless orcad host to its saved servers' notification streams whenever at least
 * one paired phone holds a live push registration, and tears everything down when none remain.
 */
export class OrcadServerNotificationForwarder {
  private readonly streams = new Map<string, SavedServerNotificationStream>()
  private stopPushWatch: (() => void) | null = null
  private stopRegistryWatch: (() => void) | null = null
  private expiryTimer: ReturnType<typeof setTimeout> | undefined
  private reconcileRetryTimer: ReturnType<typeof setTimeout> | undefined
  private reconcileRetryMs = 0
  private reconciling = false
  private reconcileRequested = false
  private active = false
  private stopped = false

  constructor(private readonly options: ForwarderOptions) {}

  start(): void {
    if (this.stopped) {
      return
    }
    this.stopPushWatch ??= this.options.registry.onPushRegistrationsChanged(() =>
      this.syncActivation()
    )
    this.syncActivation()
  }

  stop(): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    this.stopPushWatch?.()
    this.stopPushWatch = null
    this.deactivate()
  }

  private syncActivation(): void {
    if (this.stopped) {
      return
    }
    clearTimeout(this.expiryTimer)
    this.expiryTimer = undefined
    const now = Date.now()
    const targets = livePushTargets(this.options.registry.listDevices(), now)
    if (targets.length === 0) {
      this.deactivate()
      return
    }
    const maxExpiresAt = targets.reduce(
      (latest, target) => Math.max(latest, target.registration.expiresAt),
      now
    )
    this.expiryTimer = setTimeout(
      () => {
        this.expiryTimer = undefined
        this.syncActivation()
      },
      Math.min(Math.max(1_000, maxExpiresAt - now + 1_000), MAX_TIMEOUT_MS)
    )
    unrefTimer(this.expiryTimer)
    if (!this.active) {
      this.active = true
      this.stopRegistryWatch = watchRuntimeEnvironmentRegistry(
        this.options.userDataPath,
        () => this.requestReconcile(),
        'Saved server notification forwarder',
        { deferInitialBind: true }
      )
    }
    this.requestReconcile()
  }

  private deactivate(): void {
    this.active = false
    clearTimeout(this.expiryTimer)
    this.expiryTimer = undefined
    clearTimeout(this.reconcileRetryTimer)
    this.reconcileRetryTimer = undefined
    this.reconcileRetryMs = 0
    this.reconcileRequested = false
    this.stopRegistryWatch?.()
    this.stopRegistryWatch = null
    for (const stream of this.streams.values()) {
      stream.stop()
    }
    this.streams.clear()
  }

  private requestReconcile(): void {
    if (this.stopped || !this.active) {
      return
    }
    this.reconcileRequested = true
    if (!this.reconciling) {
      void this.runReconcileLoop()
    }
  }

  private scheduleReconcileRetry(): void {
    if (this.stopped || !this.active || this.reconcileRetryTimer) {
      return
    }
    this.reconcileRetryMs = Math.min(
      Math.max(RETRY_BASE_MS, this.reconcileRetryMs * 2),
      RETRY_MAX_MS
    )
    this.reconcileRetryTimer = setTimeout(() => {
      this.reconcileRetryTimer = undefined
      this.requestReconcile()
    }, this.reconcileRetryMs)
    unrefTimer(this.reconcileRetryTimer)
  }

  private async runReconcileLoop(): Promise<void> {
    this.reconciling = true
    try {
      while (this.reconcileRequested && this.active && !this.stopped) {
        this.reconcileRequested = false
        try {
          await this.reconcileOnce()
          this.reconcileRetryMs = 0
          clearTimeout(this.reconcileRetryTimer)
          this.reconcileRetryTimer = undefined
        } catch (error) {
          console.warn('[notifications] Failed to reconcile saved server streams:', error)
          this.scheduleReconcileRetry()
        }
      }
    } finally {
      this.reconciling = false
    }
  }

  private async reconcileOnce(): Promise<void> {
    const environments = await listEnvironments(this.options.userDataPath)
    if (this.stopped || !this.active) {
      return
    }
    const eligible = new Map<string, KnownRuntimeEnvironment>()
    for (const environment of environments) {
      if (isForwardableSavedServer(environment, this.options.selfPublicKeyB64)) {
        eligible.set(environment.id, environment)
      }
    }
    for (const [environmentId, stream] of this.streams) {
      const next = eligible.get(environmentId)
      if (!next || environmentPairingKey(next) !== stream.pairingKey) {
        stream.stop()
        this.streams.delete(environmentId)
      }
    }
    for (const [environmentId, environment] of eligible) {
      if (this.streams.has(environmentId)) {
        continue
      }
      const stream = new SavedServerNotificationStream(
        this.options.userDataPath,
        environment,
        this.options.mobileNotifications
      )
      this.streams.set(environmentId, stream)
      stream.start()
    }
  }
}
