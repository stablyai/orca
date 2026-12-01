import type {
  IngestHostBatchEvent,
  IngestHostRpcRequest,
  IngestHostToMainMessage,
  MainToIngestHostMessage
} from './agent-hook-ingest-protocol'

const HOST_START_TIMEOUT_MS = 4_000

export type AgentHookIngestHostConnection = {
  postMessage: (message: MainToIngestHostMessage) => void
  onMessage: (listener: (message: IngestHostToMainMessage) => void) => void
  onLost: (listener: (reason: string) => void) => void
  kill: () => void
}

export type AgentHookIngestHostSpawner = () => AgentHookIngestHostConnection

let hostSpawner: AgentHookIngestHostSpawner | null = null

export function setAgentHookIngestHostSpawner(spawner: AgentHookIngestHostSpawner | null): void {
  hostSpawner = spawner
}

export function getAgentHookIngestHostSpawner(): AgentHookIngestHostSpawner | null {
  return hostSpawner
}

export type AgentHookIngestHostCallbacks = {
  onBatch: (events: IngestHostBatchEvent[]) => void
  onRpcRequest: (request: IngestHostRpcRequest) => void
  onRpcAborted: (id: number) => void
  onHostLost: (reason: string) => void
}

export class AgentHookIngestHostClient {
  private connection: AgentHookIngestHostConnection | null = null
  private listeningPort = 0
  private stopped = false
  private lastStatusHooksEnabled: boolean | null = null
  private lastPluginWantsPreToolDecision: boolean | null = null

  get port(): number {
    return this.listeningPort
  }

  get listening(): boolean {
    return !this.stopped && this.connection !== null && this.listeningPort > 0
  }

  async start(
    config: {
      token: string
      statusHooksEnabled: boolean
      pluginWantsPreToolDecision: boolean
    },
    callbacks: AgentHookIngestHostCallbacks
  ): Promise<number | null> {
    const spawner = hostSpawner
    if (!spawner || this.stopped) {
      return null
    }
    let connection: AgentHookIngestHostConnection
    try {
      connection = spawner()
    } catch (error) {
      console.warn('[agent-hooks] failed to spawn ingest host; falling back to in-process', error)
      return null
    }
    this.connection = connection
    this.lastStatusHooksEnabled = config.statusHooksEnabled
    this.lastPluginWantsPreToolDecision = config.pluginWantsPreToolDecision

    return new Promise<number | null>((resolve) => {
      let settled = false
      let startTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        if (settled) {
          return
        }
        settled = true
        this.teardownConnection()
        console.warn('[agent-hooks] ingest host start timed out; falling back to in-process')
        resolve(null)
      }, HOST_START_TIMEOUT_MS)
      startTimer.unref?.()

      const clearStartTimer = (): void => {
        if (startTimer !== null) {
          clearTimeout(startTimer)
          startTimer = null
        }
      }

      connection.onMessage((message) => {
        if (this.stopped || this.connection !== connection) {
          return
        }
        if (!settled) {
          if (message.type === 'listening') {
            settled = true
            clearStartTimer()
            this.listeningPort = message.port
            resolve(message.port)
            return
          }
          if (message.type === 'start-error') {
            settled = true
            clearStartTimer()
            this.teardownConnection()
            console.warn(
              `[agent-hooks] ingest host failed to listen (${message.message}); falling back to in-process`
            )
            resolve(null)
            return
          }
        }
        if (message.type === 'batch') {
          callbacks.onBatch(message.events)
          return
        }
        if (message.type === 'rpc-request') {
          callbacks.onRpcRequest(message)
          return
        }
        if (message.type === 'rpc-aborted') {
          callbacks.onRpcAborted(message.id)
        }
      })

      connection.onLost((reason) => {
        if (this.stopped || this.connection !== connection) {
          return
        }
        clearStartTimer()
        this.connection = null
        this.listeningPort = 0
        if (!settled) {
          settled = true
          console.warn(
            `[agent-hooks] ingest host exited before listening (${reason}); falling back to in-process`
          )
          resolve(null)
          return
        }
        this.stopped = true
        callbacks.onHostLost(reason)
      })

      try {
        connection.postMessage({
          type: 'start',
          token: config.token,
          statusHooksEnabled: config.statusHooksEnabled,
          pluginWantsPreToolDecision: config.pluginWantsPreToolDecision
        })
      } catch (error) {
        if (!settled) {
          settled = true
          clearStartTimer()
          this.teardownConnection()
          console.warn('[agent-hooks] failed to initialize ingest host', error)
          resolve(null)
        }
      }
    })
  }

  sendConfig(update: { statusHooksEnabled?: boolean; pluginWantsPreToolDecision?: boolean }): void {
    if (this.stopped || !this.connection) {
      return
    }
    const next: { statusHooksEnabled?: boolean; pluginWantsPreToolDecision?: boolean } = {}
    if (
      update.statusHooksEnabled !== undefined &&
      update.statusHooksEnabled !== this.lastStatusHooksEnabled
    ) {
      this.lastStatusHooksEnabled = update.statusHooksEnabled
      next.statusHooksEnabled = update.statusHooksEnabled
    }
    if (
      update.pluginWantsPreToolDecision !== undefined &&
      update.pluginWantsPreToolDecision !== this.lastPluginWantsPreToolDecision
    ) {
      this.lastPluginWantsPreToolDecision = update.pluginWantsPreToolDecision
      next.pluginWantsPreToolDecision = update.pluginWantsPreToolDecision
    }
    if (next.statusHooksEnabled === undefined && next.pluginWantsPreToolDecision === undefined) {
      return
    }
    try {
      this.connection.postMessage({ type: 'config', ...next })
    } catch {
      // Host is already shutting down; crash handler covers recovery.
    }
  }

  sendReply(id: number, status: number, contentType?: string, body?: string): void {
    if (this.stopped || !this.connection) {
      return
    }
    try {
      this.connection.postMessage({
        type: 'http-reply',
        id,
        status,
        ...(contentType ? { contentType } : {}),
        ...(body !== undefined ? { body } : {})
      })
    } catch {
      // Host is already shutting down.
    }
  }

  stop(): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    const connection = this.connection
    this.connection = null
    this.listeningPort = 0
    if (!connection) {
      return
    }
    try {
      connection.postMessage({ type: 'stop' })
    } catch {
      // Connection already closed.
    }
    connection.kill()
  }

  private teardownConnection(): void {
    const connection = this.connection
    this.connection = null
    this.listeningPort = 0
    connection?.kill()
  }
}
