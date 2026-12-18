import { pendingHostQuitVeto } from '../../../startup/quit/host-shutdown-state'
import { WebSocketTransport } from '../transports/websocket/ws-transport'
import { writeWsFallbackPort } from '../transports/websocket/ws-fallback-port-store'
import { matchesStoredE2EEKeypair } from './pairing/e2ee-keypair'
import { retryMetadataLock } from './runtime-metadata'
import { RuntimeRpcWebSocketLifecycle } from './runtime-rpc-websocket-lifecycle'
import {
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  WS_BIND_HOST_ALL_INTERFACES
} from './runtime-rpc-pairing-types'

// A veto can settle while a failed bind tears down its transport.
class QuitInterruptedBind extends Error {
  constructor(readonly veto: Promise<void>) {
    super('Runtime RPC server is stopping')
  }
}

export class RuntimeRpcNetworkExposure extends RuntimeRpcWebSocketLifecycle {
  private refreshing = false

  // A fresh bind already checked its key. After yielding to another writer we must check again.
  refreshMetadata(): void {
    this.local.metadataDirty = true
    if (this.stopping) {
      return
    }
    if (this.refreshing) {
      try {
        this.local.publishTransportChange()
      } catch {
        // The existing retry will publish the latest endpoint.
      }
      return
    }
    const { signal } = this.local.listenerShutdown
    this.refreshing = true
    void retryMetadataLock(async (retry) => {
      if (!this.local.metadataDirty || signal.aborted || this.stopping) {
        return
      }
      if (retry && (await this.local.revalidateWebSocket?.()) === false) {
        return
      }
      if (!signal.aborted && !this.stopping) {
        this.local.publishTransportChange()
      }
    })
      .catch((error) => {
        console.error('[runtime] Failed to refresh runtime discovery:', error)
      })
      .finally(() => {
        this.refreshing = false
      })
  }

  protected isPairingSessionCurrent(signal: AbortSignal): boolean {
    return !signal.aborted && signal === this.local.listenerShutdown.signal
  }

  capturePairingSession(): () => boolean {
    const { signal } = this.local.listenerShutdown
    return () => this.isPairingSessionCurrent(signal) && this.local.pairingAllowed
  }

  async ensurePairingListener(): Promise<void> {
    const { signal } = this.local.listenerShutdown
    if (this.local.metadataDirty && !this.stopping) {
      const valid = await this.local.revalidateWebSocket?.()
      if (!this.isPairingSessionCurrent(signal)) {
        return
      }
      if (valid !== false) {
        this.refreshMetadata()
      }
    }
    if (!this.registryActive || this.stopping || this.wsBoundHost || !this.lastBinding) {
      return
    }
    this.assertBindAllowed()
    this.local.networkExposurePromise ??= this.restoreWebSocket().finally(() => {
      this.local.networkExposurePromise = null
    })
    await this.local.networkExposurePromise
  }

  // Advertise addresses the widened listener will answer, not its current loopback bind.
  getNetworkExposureBindHost(): string {
    return this.pinnedBindHost ?? WS_BIND_HOST_ALL_INTERFACES
  }

  // The host the listener answers on right now, before any widening; null until it starts.
  getBoundWebSocketHost(): string | null {
    return this.wsBoundHost
  }

  // LAN opt-in rebinds loopback and disconnects local clients; reuse their already-issued port so all endpoints can reconnect (STA-2370).
  async ensureNetworkExposure(current: () => boolean = () => true): Promise<void> {
    const { signal } = this.local.listenerShutdown
    await this.ensurePairingListener()
    // A shared widening may have lost its original requester while checking the key.
    while (this.local.networkExposurePromise && this.isPairingSessionCurrent(signal) && current()) {
      await this.local.networkExposurePromise
    }
    if (!this.isPairingSessionCurrent(signal) || !current()) {
      throw new Error('Runtime RPC server is stopping')
    }
    // A pinned bind is the operator's exposure choice: never widen it; offers advertise only what it answers.
    if (this.pinnedBindHost) {
      return
    }
    if (
      !this.enableWebSocket ||
      this.stopping ||
      this.wsBoundHost === WS_BIND_HOST_ALL_INTERFACES
    ) {
      return
    }
    this.assertBindAllowed()
    // Coalesce pairing rebinds or competing stop/start races can strand the listener on another port.
    this.local.networkExposurePromise ??= this.widenWebSocketBind(current).finally(() => {
      this.local.networkExposurePromise = null
    })
    return this.local.networkExposurePromise
  }

  private assertBindAllowed(): void {
    const veto = pendingHostQuitVeto()
    if (veto) {
      throw new QuitInterruptedBind(veto)
    }
    this.local.assertPairingAllowed()
  }

  private async identityMatches(): Promise<boolean> {
    const keypair = this.local.keypair
    const matches = !!keypair && (await matchesStoredE2EEKeypair(this.userDataPath, keypair))
    this.assertBindAllowed()
    return matches
  }

  protected async widenWebSocketBind(requested: () => boolean): Promise<void> {
    const current = this.local.activeTransports.find(
      (transport): transport is WebSocketTransport => transport instanceof WebSocketTransport
    )
    if (!current) {
      return
    }
    if (!(await this.identityMatches()) || !this.local.activeTransports.includes(current)) {
      throw new Error(E2EE_KEY_UNAVAILABLE_GUIDANCE)
    }
    if (!requested()) {
      return
    }
    try {
      const port = current.resolvedPort
      await this.dropWebSocket(current)
      await this.bindWebSocket(WS_BIND_HOST_ALL_INTERFACES, port, requested)
    } catch (error) {
      if (!this.stopping) {
        await this.recoverWebSocket()
        if (!this.wsBoundHost) {
          this.refreshMetadata()
        } else if (!requested()) {
          return
        }
      }
      throw error
    }
  }

  private async recoverWebSocket(): Promise<void> {
    let veto = pendingHostQuitVeto()
    if (!veto) {
      try {
        await this.restoreWebSocket()
        return
      } catch (error) {
        veto = error instanceof QuitInterruptedBind ? error.veto : pendingHostQuitVeto()
        if (!veto) {
          console.error('[runtime] Failed to restore WebSocket transport:', error)
          return
        }
      }
    }
    const { signal } = this.local.listenerShutdown
    const binding = this.lastBinding
    const resume = async (pending: Promise<void>): Promise<void> => {
      const interrupted = this.local.networkExposurePromise
      await pending
      if (this.local.networkExposurePromise === interrupted) {
        await interrupted?.catch(() => {})
      }
      if (
        !this.isPairingSessionCurrent(signal) ||
        this.wsBoundHost ||
        this.lastBinding !== binding
      ) {
        return
      }
      try {
        await this.ensurePairingListener()
      } catch (error) {
        const next = error instanceof QuitInterruptedBind ? error.veto : pendingHostQuitVeto()
        if (next) {
          return resume(next)
        }
        throw error
      }
    }
    void resume(veto).catch((error) =>
      console.error('[runtime] Failed to restore WebSocket after quit veto:', error)
    )
  }

  private async restoreWebSocket(): Promise<void> {
    const binding = this.lastBinding
    if (binding && (await this.identityMatches())) {
      await this.bindWebSocket(binding.host, binding.port)
    }
  }

  private async bindWebSocket(
    host: string,
    port: number,
    requested?: () => boolean
  ): Promise<void> {
    const { transport, endpoint } = await this.startWebSocketTransport({
      host,
      port,
      preferPinnedPort: true,
      requirePinnedPort: this.requirePinnedWsPort,
      assertRunning: () => {
        this.assertBindAllowed()
        if (requested && !requested()) {
          throw new Error('Network pairing request superseded')
        }
      }
    })
    this.trackWebSocket(transport, endpoint)
    try {
      if (this.wsPort !== 0 && transport.resolvedPort !== this.wsPort) {
        writeWsFallbackPort(this.userDataPath, transport.resolvedPort)
      }
    } catch (error) {
      console.error('[runtime] Failed to persist pairing port:', error)
    }
    this.refreshMetadata()
  }
}
