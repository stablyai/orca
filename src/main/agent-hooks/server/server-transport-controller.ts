import type { Server } from 'node:http'
import { AgentHookIngestHostClient } from '../host/agent-hook-ingest-host-client'
import type { IngestHostConfig } from '../host/agent-hook-ingest-host-protocol'
import { getAgentHookIngestHostSpawner } from '../host/agent-hook-ingest-host-spawn'
import { HostedIngestDispatcher } from './server-hosted-ingest'
import type { HostedIngestServerBridge } from './server-hosted-ingest-bridge'
import {
  startInProcessAgentHookHttpServer,
  type InProcessHttpBridge
} from './server-in-process-http'

export type HostedTransportCallbacks = {
  isCurrent(): boolean
  getIdentity(): { token: string; env: string }
  getCurrentConfig(): IngestHostConfig
  createInProcessBridge(): InProcessHttpBridge
  createHostedBridge(): HostedIngestServerBridge
  onInitialReady(port: number): void
  onPortChanged(port: number): void
}

/**
 * Coordinates the stateless ingest utility host and its in-process HTTP fallback for one
 * AgentHookServer start lifecycle. Keeps main's server-lifecycle focused on state ownership.
 */
export class AgentHookTransportController {
  private ingestHostClient: AgentHookIngestHostClient | null = null
  private fallbackServer: Server | null = null
  private hostedReady = false
  private fallbackStarting = false

  hasActiveTransport(): boolean {
    return Boolean(this.fallbackServer || this.ingestHostClient)
  }

  isListening(): boolean {
    return Boolean(this.hostedReady || this.fallbackServer?.listening)
  }

  updateConfig(config: IngestHostConfig): void {
    this.ingestHostClient?.updateConfig(config)
  }

  async start(callbacks: HostedTransportCallbacks): Promise<void> {
    const hosted = await this.startHosted(callbacks)
    if (!callbacks.isCurrent()) {
      return
    }
    if (!hosted) {
      this.fallbackServer = await startInProcessAgentHookHttpServer(
        callbacks.createInProcessBridge(),
        callbacks.isCurrent,
        callbacks.onInitialReady
      )
    }
  }

  stop(): void {
    this.hostedReady = false
    this.fallbackStarting = false
    this.ingestHostClient?.stop()
    this.ingestHostClient = null
    this.fallbackServer?.close()
    this.fallbackServer = null
  }

  private async startFallback(callbacks: HostedTransportCallbacks): Promise<void> {
    if (
      !callbacks.isCurrent() ||
      this.fallbackServer ||
      this.hostedReady ||
      this.fallbackStarting
    ) {
      return
    }
    this.fallbackStarting = true
    try {
      const server = await startInProcessAgentHookHttpServer(
        callbacks.createInProcessBridge(),
        () => callbacks.isCurrent() && !this.hostedReady,
        (boundPort) => {
          if (!callbacks.isCurrent() || this.hostedReady) {
            return
          }
          callbacks.onPortChanged(boundPort)
        }
      )
      if (!callbacks.isCurrent() || this.hostedReady) {
        server.close()
        return
      }
      this.fallbackServer = server
    } catch (error) {
      console.error('[agent-hooks] fallback listener failed to start', error)
    } finally {
      this.fallbackStarting = false
    }
  }

  private async startHosted(callbacks: HostedTransportCallbacks): Promise<boolean> {
    const spawner = getAgentHookIngestHostSpawner()
    if (!spawner) {
      return false
    }
    const dispatcher = new HostedIngestDispatcher(callbacks.createHostedBridge())
    const client = new AgentHookIngestHostClient(spawner, callbacks.getIdentity(), {
      getCurrentConfig: callbacks.getCurrentConfig,
      onBatch: (items) => dispatcher.handleBatch(items),
      onRpc: (request, reply, registerCancel) =>
        dispatcher.handleRpc(request, reply, registerCancel),
      onHostReady: (boundPort) => {
        if (!callbacks.isCurrent() || this.ingestHostClient !== client) {
          return
        }
        this.hostedReady = true
        callbacks.onPortChanged(boundPort)
        const fallback = this.fallbackServer
        this.fallbackServer = null
        fallback?.close()
      },
      onHostLost: ({ willRestart }) => {
        if (!callbacks.isCurrent() || this.ingestHostClient !== client) {
          return
        }
        this.hostedReady = false
        if (!willRestart) {
          this.ingestHostClient = null
        }
        void this.startFallback(callbacks)
      }
    })
    this.ingestHostClient = client
    try {
      const boundPort = await client.start()
      if (!callbacks.isCurrent()) {
        client.stop()
        if (this.ingestHostClient === client) {
          this.ingestHostClient = null
        }
        return true
      }
      this.hostedReady = true
      callbacks.onInitialReady(boundPort)
      return true
    } catch (error) {
      console.warn(
        '[agent-hooks] ingest host unavailable; falling back to in-process listener',
        error
      )
      client.stop()
      if (this.ingestHostClient === client) {
        this.ingestHostClient = null
      }
      this.hostedReady = false
      return false
    }
  }
}
