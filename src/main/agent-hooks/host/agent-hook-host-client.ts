import type { WebContents } from 'electron'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import type { HookServerStartOptions } from '../server/server-types'
import type {
  AgentHookHostCommandMethod,
  AgentHookHostRpcMethod,
  AgentHookHostToMainMessage,
  AgentHookMainToHostMessage
} from './agent-hook-host-protocol'
import type {
  AgentHookHostCallbacks,
  AgentHookHostSpawner,
  AgentHookHostStartedResult
} from './agent-hook-host-spawn'
import type { PaneRendererMeta } from './agent-hook-renderer-event'

const HOST_START_TIMEOUT_MS = 6_000
const HOST_RPC_TIMEOUT_MS = 10_000

/**
 * Main-process client for the agent-hook utility host worker. Owns the control channel, forwards
 * commands/RPCs, and hands each BrowserWindow a direct MessagePort to the host.
 */
export class AgentHookHostClient {
  private worker: HostedWorkerThread | null = null
  private started = false
  private stopping = false
  private nextReqId = 0
  private readonly pendingRpcs = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private readonly connectedRenderers = new Set<WebContents>()

  constructor(
    private readonly spawner: AgentHookHostSpawner,
    private readonly callbacks: AgentHookHostCallbacks
  ) {}

  get isActive(): boolean {
    return this.worker !== null && this.started && !this.stopping
  }

  async start(options?: HookServerStartOptions): Promise<AgentHookHostStartedResult | null> {
    this.stopping = false
    let worker: HostedWorkerThread
    try {
      worker = this.spawner.spawn()
    } catch (error) {
      console.warn(
        '[agent-hooks] utility host unavailable; falling back to in-process server:',
        error instanceof Error ? error.message : String(error)
      )
      return null
    }
    this.worker = worker

    const reqId = ++this.nextReqId
    const startResult = await new Promise<AgentHookHostStartedResult | null>((resolve) => {
      let settled = false
      const settle = (value: AgentHookHostStartedResult | null, fallbackReason?: string): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        if (value === null && fallbackReason) {
          console.warn(
            '[agent-hooks] utility host unavailable; falling back to in-process server:',
            fallbackReason
          )
        }
        resolve(value)
      }
      const timer = setTimeout(() => settle(null, 'start-timeout'), HOST_START_TIMEOUT_MS)
      timer.unref?.()

      worker.on('message', (message: AgentHookHostToMainMessage) => {
        if (!message || typeof message !== 'object') {
          return
        }
        if (message.type === 'started' && message.reqId === reqId) {
          this.started = true
          settle({
            port: message.port,
            token: message.token,
            env: message.env,
            endpointFilePath: message.endpointFilePath,
            rows: message.rows
          })
          return
        }
        if (message.type === 'startError' && message.reqId === reqId) {
          settle(null, message.message)
          return
        }
        this.handleMessage(message)
      })
      worker.on('error', (error: Error) => {
        if (!settled) {
          settle(null, error.message)
        } else if (!this.stopping) {
          this.handleUnexpectedExit(`error: ${error.message}`)
        }
      })
      worker.once('exit', (code: number) => {
        if (!settled) {
          settle(null, `exited (${code})`)
        } else if (!this.stopping) {
          this.handleUnexpectedExit(`exited (${code})`)
        }
      })
      const request: AgentHookMainToHostMessage = { type: 'start', reqId, options }
      worker.postMessage(request)
    })

    if (!startResult) {
      this.teardownWorker()
      return null
    }
    const probe = this.spawner.connectDirectPort(worker)
    if (!probe) {
      console.warn(
        '[agent-hooks] utility host fell back in-process; using in-process agent-hook server'
      )
      this.teardownWorker()
      return null
    }
    probe.close()

    for (const contents of this.connectedRenderers) {
      if (!contents.isDestroyed()) {
        this.attachPortToRenderer(contents)
      }
    }
    return startResult
  }

  connectRenderer(contents: WebContents): boolean {
    if (contents.isDestroyed()) {
      return false
    }
    if (!this.connectedRenderers.has(contents)) {
      this.connectedRenderers.add(contents)
      contents.once('destroyed', () => {
        this.connectedRenderers.delete(contents)
      })
    }
    return this.isActive ? this.attachPortToRenderer(contents) : false
  }

  private attachPortToRenderer(contents: WebContents): boolean {
    if (!this.worker || !this.started || contents.isDestroyed()) {
      return false
    }
    const port = this.spawner.connectDirectPort(this.worker)
    if (!port) {
      return false
    }
    if (contents.isDestroyed()) {
      port.close()
      return false
    }
    try {
      contents.postMessage('agentStatus:port', null, [port])
      return true
    } catch {
      port.close()
      return false
    }
  }

  sendCommand(method: AgentHookHostCommandMethod, args: unknown[]): void {
    if (!this.isActive || !this.worker) {
      return
    }
    this.worker.postMessage({ type: 'command', method, args } satisfies AgentHookMainToHostMessage)
  }

  callRpc(method: AgentHookHostRpcMethod, args: unknown[]): Promise<unknown> {
    if (!this.isActive || !this.worker) {
      return Promise.reject(new Error('Agent-hook utility host is not active'))
    }
    const reqId = ++this.nextReqId
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(reqId)
        reject(new Error(`Host RPC ${method} timed out`))
      }, HOST_RPC_TIMEOUT_MS)
      timer.unref?.()
      this.pendingRpcs.set(reqId, { resolve, reject, timer })
      this.worker!.postMessage({
        type: 'rpc',
        reqId,
        method,
        args
      } satisfies AgentHookMainToHostMessage)
    })
  }

  setPaneMeta(paneKey: string, meta: PaneRendererMeta | null): void {
    if (this.isActive && this.worker) {
      this.worker.postMessage({
        type: 'paneMeta',
        paneKey,
        meta
      } satisfies AgentHookMainToHostMessage)
    }
  }

  setPluginToolHooksWanted(before: boolean, after: boolean): void {
    if (this.isActive && this.worker) {
      this.worker.postMessage({
        type: 'pluginToolHooksWanted',
        before,
        after
      } satisfies AgentHookMainToHostMessage)
    }
  }

  stop(options?: { keepStatus?: boolean }): void {
    this.stopping = true
    if (this.worker && this.started) {
      try {
        this.worker.postMessage({ type: 'stop', options } satisfies AgentHookMainToHostMessage)
      } catch {
        // Host already exited.
      }
    }
    this.teardownWorker()
  }

  private teardownWorker(): void {
    const worker = this.worker
    this.worker = null
    this.started = false
    for (const [reqId, pending] of this.pendingRpcs) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Agent-hook utility host stopped'))
      this.pendingRpcs.delete(reqId)
    }
    if (worker) {
      void worker.terminate().catch(() => undefined)
    }
  }

  private handleUnexpectedExit(reason: string): void {
    if (!this.worker) {
      return
    }
    console.warn(`[agent-hooks] utility host stopped unexpectedly (${reason})`)
    this.teardownWorker()
    this.callbacks.onHostLost(reason)
  }

  private handleMessage(message: AgentHookHostToMainMessage): void {
    switch (message.type) {
      case 'statusBatch':
        this.callbacks.onStatusBatch(message.batch)
        break
      case 'claudeStatusLine':
        this.callbacks.onClaudeStatusLine(message.event)
        break
      case 'transportInterference':
        this.callbacks.onTransportInterference(message.report)
        break
      case 'paneKeyAliasPersist':
        this.callbacks.onPaneKeyAliasPersist(message.entries)
        break
      case 'rpcReply': {
        const pending = this.pendingRpcs.get(message.reqId)
        if (!pending) {
          break
        }
        this.pendingRpcs.delete(message.reqId)
        clearTimeout(pending.timer)
        if (message.error !== undefined) {
          pending.reject(new Error(message.error))
        } else {
          pending.resolve(message.result)
        }
        break
      }
      case 'mainRpc':
        void Promise.resolve()
          .then(() => this.callbacks.onMainRpc(message.request))
          .then(
            (result) => {
              if (this.worker && this.started) {
                this.worker.postMessage({
                  type: 'mainRpcReply',
                  reqId: message.reqId,
                  result
                } satisfies AgentHookMainToHostMessage)
              }
            },
            (error: unknown) => {
              if (this.worker && this.started) {
                this.worker.postMessage({
                  type: 'mainRpcReply',
                  reqId: message.reqId,
                  error: error instanceof Error ? error.message : String(error)
                } satisfies AgentHookMainToHostMessage)
              }
            }
          )
        break
      case 'started':
      case 'startError':
      case 'stopped':
        break
    }
  }
}
