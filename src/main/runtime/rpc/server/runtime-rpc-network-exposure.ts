import { WebSocketTransport } from '../transports/websocket/ws-transport'
import { writeWsFallbackPort } from '../transports/websocket/ws-fallback-port-store'
import { retryMetadataLock } from './runtime-metadata'
import { RuntimeRpcWebSocketLifecycle } from './runtime-rpc-websocket-lifecycle'
import { WS_BIND_HOST_ALL_INTERFACES, WS_BIND_HOST_LOOPBACK } from './runtime-rpc-pairing-types'

export class RuntimeRpcNetworkExposure extends RuntimeRpcWebSocketLifecycle {
  private refreshing = false

  // Serve immediately, even when the writer lock is busy. The watch repairs longer outages.
  refreshMetadata(): void {
    this.local.metadataDirty = true
    this.retryPendingMetadata()
  }

  retryPendingMetadata(): void {
    if (!this.local.metadataDirty || this.stopping) {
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
    void retryMetadataLock(() => {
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

  // Advertise addresses the widened listener will answer, not its current loopback bind.
  getNetworkExposureBindHost(): string {
    return this.pinnedBindHost ?? WS_BIND_HOST_ALL_INTERFACES
  }

  // The host the listener answers on right now, before any widening; null until it starts.
  getBoundWebSocketHost(): string | null {
    return this.wsBoundHost
  }

  // LAN opt-in rebinds loopback and disconnects local clients; reuse their already-issued port so all endpoints can reconnect (STA-2370).
  async ensureNetworkExposure(): Promise<void> {
    this.retryPendingMetadata()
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
    this.local.assertPairingAllowed()
    // Coalesce pairing rebinds or competing stop/start races can strand the listener on another port.
    if (!this.networkExposurePromise) {
      this.networkExposurePromise = this.widenWebSocketBind().finally(() => {
        this.networkExposurePromise = null
      })
    }
    return this.networkExposurePromise
  }

  protected async widenWebSocketBind(): Promise<void> {
    const current = this.local.activeTransports.find(
      (transport): transport is WebSocketTransport => transport instanceof WebSocketTransport
    )
    if (!current) {
      return
    }
    const index = this.local.activeTransports.indexOf(current)
    const previousPort = current.resolvedPort
    let widened: { transport: WebSocketTransport; endpoint: string }
    try {
      // Detach old listener, then reattach new transport to the same wiring so relay state/revocation survive.
      this.detachWebSocketWiring?.()
      await current.stop()
      widened = await this.startWebSocketTransport({
        host: WS_BIND_HOST_ALL_INTERFACES,
        assertRunning: () => this.local.assertPairingAllowed(),
        port: previousPort,
        preferPinnedPort: true
      })
    } catch (error) {
      if (this.stopping) {
        throw error
      }
      // Failed wide bind must restore loopback on the same port, retain retry state, then propagate failure; never advertise unserved LAN.
      console.error('[runtime] Failed to widen WebSocket transport for pairing:', error)
      await this.recoverWebSocketBindAfterFailedWiden(index, previousPort)
      throw error
    }
    // Track live wide transport before metadata write so persistence failure cannot orphan it outside shutdown.
    this.local.activeTransports[index] = widened.transport
    const metaIndex = this.transports.findIndex((meta) => meta.kind === 'websocket')
    if (metaIndex !== -1) {
      this.transports[metaIndex] = { kind: 'websocket', endpoint: widened.endpoint }
    }
    try {
      // Persist any fallback port so paired endpoints match it on restart (STA-1511).
      if (this.wsPort !== 0 && widened.transport.resolvedPort !== this.wsPort) {
        writeWsFallbackPort(this.userDataPath, widened.transport.resolvedPort)
      }
    } catch (persistError) {
      // Persistence failure cannot undo an already-live tracked listener; in-memory endpoint is valid.
      console.error(
        '[runtime] Widened WebSocket listener but failed to persist pairing metadata:',
        persistError
      )
    }
    this.refreshMetadata()
  }

  // Restore a failed widen's loopback listener; retain loopback bound-host state for later exposure retry.
  protected async recoverWebSocketBindAfterFailedWiden(
    index: number,
    previousPort: number
  ): Promise<void> {
    let restored: { transport: WebSocketTransport; endpoint: string }
    try {
      restored = await this.startWebSocketTransport({
        host: WS_BIND_HOST_LOOPBACK,
        port: previousPort,
        preferPinnedPort: true
      })
    } catch (recoveryError) {
      // If loopback recovery also fails, drop dead WS metadata; Unix still serves until restart.
      console.error(
        '[runtime] Failed to restore WebSocket transport after widen failure:',
        recoveryError
      )
      this.local.activeTransports.splice(index, 1)
      const metaIndex = this.transports.findIndex((meta) => meta.kind === 'websocket')
      if (metaIndex !== -1) {
        this.transports.splice(metaIndex, 1)
      }
      this.wsBoundHost = null
      this.refreshMetadata()
      return
    }
    // Track restored loopback before persistence so write failure cannot orphan a live listener.
    this.local.activeTransports[index] = restored.transport
    const metaIndex = this.transports.findIndex((meta) => meta.kind === 'websocket')
    if (metaIndex !== -1) {
      this.transports[metaIndex] = { kind: 'websocket', endpoint: restored.endpoint }
    }
    this.refreshMetadata()
  }
}
