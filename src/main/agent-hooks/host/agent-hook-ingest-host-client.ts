import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { AGENT_HOOK_INGEST_HOST_NAME } from './agent-hook-ingest-host-name'
import {
  unwrapIngestPortMessage,
  type IngestBatchItem,
  type IngestHostConfig,
  type IngestHostRpcRequest,
  type IngestHostToMainMessage,
  type MainToIngestHostMessage
} from './agent-hook-ingest-host-protocol'
import type {
  AgentHookIngestHostSpawner,
  SpawnedAgentHookIngestProcess
} from './agent-hook-ingest-host-spawn'

const HOST_READY_TIMEOUT_MS = 4_000
const CRASH_LIMIT = 3
const CRASH_WINDOW_MS = 5 * 60_000
const RESTART_BACKOFF_MS = [250, 1_000, 2_000] as const

export type IngestHostRpcReply = (reply: {
  status: number
  contentType?: string
  body?: string
}) => void

export type AgentHookIngestHostClientCallbacks = {
  getCurrentConfig(): IngestHostConfig
  onBatch(items: IngestBatchItem[]): void
  onRpc(
    request: IngestHostRpcRequest,
    reply: IngestHostRpcReply,
    registerCancel: (onCancel: () => void) => void
  ): void
  onHostReady(port: number): void
  onHostLost(info: { willRestart: boolean }): void
}

type ActiveProcess = {
  proc: SpawnedAgentHookIngestProcess
  ready: boolean
  retired: boolean
  readyTimer?: ReturnType<typeof setTimeout>
  rpcCancels: Map<number, () => void>
}

/**
 * Main-process supervisor for the stateless agent-hook ingest utility process. Owns spawn,
 * MessagePort wiring, crash-loop accounting, and restart while keeping all hook state on main.
 */
export class AgentHookIngestHostClient {
  private active: ActiveProcess | null = null
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private readonly crashTimestamps: number[] = []
  private stopped = false

  constructor(
    private readonly spawner: AgentHookIngestHostSpawner,
    private readonly identity: { token: string; env: string },
    private readonly callbacks: AgentHookIngestHostClientCallbacks,
    private readonly options?: {
      readyTimeoutMs?: number
      restartBackoffMs?: readonly number[]
      crashLimit?: number
      crashWindowMs?: number
      now?: () => number
    }
  ) {}

  start(): Promise<number> {
    if (this.stopped) {
      return Promise.reject(new Error('Agent hook ingest host client is stopped'))
    }
    return this.spawnProcess(false)
  }

  updateConfig(config: IngestHostConfig): void {
    if (this.active && !this.active.retired && !this.stopped) {
      this.post(this.active, { type: 'config', ...config })
    }
  }

  stop(): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    clearTimeout(this.restartTimer)
    this.restartTimer = undefined
    const active = this.active
    this.active = null
    if (active) {
      this.retireProcess(active, true)
    }
  }

  private post(active: ActiveProcess, message: MainToIngestHostMessage): void {
    try {
      active.proc.port.postMessage(message)
    } catch {
      // Port already closed.
    }
  }

  private spawnProcess(isRestart: boolean): Promise<number> {
    const readyTimeoutMs = this.options?.readyTimeoutMs ?? HOST_READY_TIMEOUT_MS
    let proc: SpawnedAgentHookIngestProcess
    try {
      proc = this.spawner()
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    const active: ActiveProcess = { proc, ready: false, retired: false, rpcCancels: new Map() }
    this.active = active

    return new Promise<number>((resolve, reject) => {
      let settled = false
      const settle = (fn: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(active.readyTimer)
        active.readyTimer = undefined
        fn()
      }

      active.readyTimer = setTimeout(() => {
        if (active.retired || active.ready) {
          return
        }
        this.retireProcess(active, true)
        settle(() => reject(new Error(`${AGENT_HOOK_INGEST_HOST_NAME} startup timed out`)))
      }, readyTimeoutMs)
      active.readyTimer.unref?.()

      proc.port.on('message', (eventOrData: unknown) => {
        if (active.retired || this.stopped || this.active !== active) {
          return
        }
        const message = unwrapIngestPortMessage(eventOrData) as IngestHostToMainMessage | null
        if (!message || typeof message !== 'object' || !('type' in message)) {
          return
        }
        switch (message.type) {
          case 'ready':
            active.ready = true
            settle(() => resolve(message.port))
            if (isRestart) {
              this.callbacks.onHostReady(message.port)
            }
            break
          case 'start-error':
            this.retireProcess(active, true)
            settle(() => reject(new Error(message.message)))
            break
          case 'batch':
            this.callbacks.onBatch(message.items)
            break
          case 'rpc':
            this.handleRpc(active, message)
            break
          case 'rpc-cancel': {
            const cancel = active.rpcCancels.get(message.id)
            if (cancel) {
              active.rpcCancels.delete(message.id)
              cancel()
            }
            break
          }
          case 'stopped':
            break
        }
      })

      proc.onExit((code) => {
        if (active.retired) {
          return
        }
        const wasReady = active.ready
        this.retireProcess(active, false)
        if (!wasReady) {
          settle(() => reject(new Error(`${AGENT_HOOK_INGEST_HOST_NAME} exited before ready (${code})`)))
          return
        }
        if (!this.stopped) {
          this.handleUnexpectedExit(code)
        }
      })

      proc.port.start?.()
      this.post(active, {
        type: 'start',
        token: this.identity.token,
        env: this.identity.env,
        ...this.callbacks.getCurrentConfig()
      })
    })
  }

  private handleRpc(active: ActiveProcess, request: IngestHostRpcRequest): void {
    let replied = false
    const reply: IngestHostRpcReply = (response) => {
      if (replied || active.retired || this.stopped || this.active !== active) {
        return
      }
      replied = true
      active.rpcCancels.delete(request.id)
      this.post(active, {
        type: 'rpc-reply',
        id: request.id,
        status: response.status,
        ...(response.contentType !== undefined ? { contentType: response.contentType } : {}),
        ...(response.body !== undefined ? { body: response.body } : {})
      })
    }
    this.callbacks.onRpc(request, reply, (onCancel) => {
      if (!replied && !active.retired) {
        active.rpcCancels.set(request.id, onCancel)
      }
    })
  }

  private recordCrash(): { count: number; canRestart: boolean } {
    const now = this.options?.now?.() ?? Date.now()
    const windowMs = this.options?.crashWindowMs ?? CRASH_WINDOW_MS
    const limit = this.options?.crashLimit ?? CRASH_LIMIT
    while (this.crashTimestamps.length > 0 && now - this.crashTimestamps[0]! > windowMs) {
      this.crashTimestamps.shift()
    }
    this.crashTimestamps.push(now)
    return { count: this.crashTimestamps.length, canRestart: this.crashTimestamps.length < limit }
  }

  private handleUnexpectedExit(code: number): void {
    const { count, canRestart } = this.recordCrash()
    recordDurableCrashBreadcrumb('agent_hook_ingest_host_exited', {
      serviceName: AGENT_HOOK_INGEST_HOST_NAME,
      code,
      recentCrashes: count,
      willRestart: canRestart
    })
    this.callbacks.onHostLost({ willRestart: canRestart })
    if (canRestart && !this.stopped) {
      this.scheduleRestart(count)
    }
  }

  private scheduleRestart(attempt: number): void {
    const backoffs = this.options?.restartBackoffMs ?? RESTART_BACKOFF_MS
    const delayMs = backoffs[Math.min(Math.max(attempt - 1, 0), backoffs.length - 1)] ?? 1_000
    clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      if (this.stopped) {
        return
      }
      void this.spawnProcess(true).catch(() => {
        if (this.stopped) {
          return
        }
        const { count, canRestart } = this.recordCrash()
        if (canRestart) {
          this.scheduleRestart(count)
        }
      })
    }, delayMs)
    this.restartTimer.unref?.()
  }

  private retireProcess(active: ActiveProcess, terminate: boolean): void {
    if (active.retired) {
      return
    }
    active.retired = true
    clearTimeout(active.readyTimer)
    active.readyTimer = undefined
    if (this.active === active) {
      this.active = null
    }
    for (const cancel of active.rpcCancels.values()) {
      cancel()
    }
    active.rpcCancels.clear()
    if (terminate) {
      this.post(active, { type: 'stop' })
    }
    active.proc.port.close?.()
    if (terminate) {
      try {
        active.proc.kill()
      } catch {
        // Already exited.
      }
    }
  }
}
