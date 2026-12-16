import type { Client as SshClient, ConnectConfig } from 'ssh2'
import {
  spawnProxyCommand,
  type resolveEffectiveProxy
} from '../system-transport/ssh-proxy-command'
import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import { SshConnectionBase } from './ssh-connection-base'

export abstract class SshConnectionTeardown extends SshConnectionBase {
  // ssh2 may destroy proxy sockets on auth failure; retry with a new process/stream.
  protected respawnProxy(
    config: ConnectConfig,
    proxy: ReturnType<typeof resolveEffectiveProxy> | null | undefined,
    connectGeneration: number
  ): void {
    if (!proxy) {
      return
    }
    // Only the current attempt may kill its proxy process.
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    this.proxyProcess?.kill()
    const p = spawnProxyCommand(proxy, config.host!, config.port!, config.username!)
    this.proxyProcess = p.process
    config.sock = p.sock
  }

  // Late old-client events must not clear a successful reconnect.
  protected setupDisconnectHandler(client: SshClient): void {
    const onDrop = () => {
      if (this.disposed || this.client !== client) {
        return
      }
      this.client = null
      this.reconnector.scheduleReconnect()
    }
    client.on('end', onDrop)
    client.on('close', onDrop)
    client.on('error', (err) => {
      if (this.disposed || this.client !== client) {
        return
      }
      console.warn(`[ssh] Connection error for ${this.target.label}: ${err.message}`)
      this.client = null
      try {
        client.destroy()
      } catch {
        /* best-effort socket teardown */
      }
      this.reconnector.scheduleReconnect()
    })
  }

  private closePendingSsh2Clients(): void {
    for (const client of this.pendingSsh2Clients) {
      try {
        // Call destroy() directly: ssh2's destroy() checks socket.writable and becomes a no-op after end().
        client.destroy()
      } catch {
        // The startup socket may already be closing.
      }
    }
    this.pendingSsh2Clients.clear()
  }

  protected closeTransportsForReconnect(): void {
    this.connectGeneration += 1
    const client = this.client
    this.client = null
    try {
      client?.destroy()
    } catch {
      /* best-effort transport teardown */
    }
    this.credentialAbortController.abort()
    this.credentialAbortController = new AbortController()
    this.closeSessionTransports()
  }

  /** Teardown shared by reconnect and disconnect, after each has closed the ssh2 client. */
  protected closeSessionTransports(): void {
    this.closePendingSsh2Clients()
    this.killProxy()
    this.systemOperationAbortController.abort()
    this.systemOperationAbortController = new AbortController()
    for (const channel of this.systemCommandChannels) {
      channel.close()
    }
    this.systemCommandChannels.clear()
    this.resetSystemTransport()
  }

  protected resetSystemTransportIfCurrent(connectGeneration: number): void {
    if (this.isCurrentConnectAttempt(connectGeneration)) {
      this.resetSystemTransport()
    }
  }

  protected resetSystemTransport(): void {
    const verifiedHostKey = this.systemSshVerifiedHostKey
    this.systemSshVerifiedHostKey = null
    if (verifiedHostKey) {
      this.systemSshVerifiedHostKeyCleanup = this.systemSshVerifiedHostKeyCleanup
        .then(() => verifiedHostKey.dispose())
        .catch((error: unknown) => {
          console.warn('[ssh] could not remove the verified host-key file:', error)
        })
    }
    this.systemSshLoopbackRouteAbortController?.abort()
    this.systemSshLoopbackRouteAbortController = null
    this.systemSshLoopbackRouteStartingGeneration = null
    this.systemSshLoopbackRoute?.dispose()
    this.systemSshLoopbackRoute = null
    this.systemSshResolvedConfig = null
    this.systemSshControlMasterDisabledForSession = false
    this.systemSshGssapiOnlyForSession = false
    this.useSystemSshTransport = false
  }

  protected killProxyIfCurrent(connectGeneration: number): void {
    if (this.isCurrentConnectAttempt(connectGeneration)) {
      this.killProxy()
    }
  }

  protected killProxy(): void {
    this.proxyProcess?.kill()
    this.proxyProcess = null
  }
}
