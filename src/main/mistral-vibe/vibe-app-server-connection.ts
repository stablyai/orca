import type { z } from 'zod'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  AcpAgentConnection,
  type AcpAgentConnectionOptions
} from '../acp/process/acp-agent-connection'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import type { ProviderProcessSpawner } from '../provider-process/provider-process-spawn'
import type { AcpSessionCallOptions } from '../acp/protocol/acp-session-call'
import { settleAcpSessionCall } from '../acp/protocol/acp-session-call'
import {
  AcpAgentError,
  AcpConnectionClosedError,
  AcpInvalidResponseError
} from '../acp/transport/acp-errors'
import type { AcpRequestContext } from '../acp/transport/acp-json-rpc-peer'
import { vibeObject, vibeString, type VibeRequest } from './vibe-wire-values'
import { answerVibeCallback } from './vibe-callbacks'
import { VibeLiveUsage } from '../mistral-vibe-analytics/live-usage'
import { VibeAppServerState } from './vibe-app-server-state'
import { VibeAppServerCalls } from './vibe-app-server-calls'
import { VibeAppServerControls } from './vibe-app-server-controls'
import { handleVibeNotification } from './vibe-app-server-events'

export class VibeAppServerConnection extends AcpAgentConnection {
  private readonly state: VibeAppServerState
  private readonly calls: VibeAppServerCalls
  private readonly controls: VibeAppServerControls
  constructor(
    launch: ProviderProcessLaunch,
    options: AcpAgentConnectionOptions = {},
    spawn?: ProviderProcessSpawner
  ) {
    super(
      launch,
      {
        ...options,
        onRequest: (method, params, context) => this.callback(method, params, context, options),
        onExit: (error, context) => {
          void this.state.usage.dispose()
          options.onExit?.(error, context)
        },
        onClose: (error) => {
          if (this.state) {
            this.state.endPending(error)
            void this.state.usage.dispose()
          }
          options.onClose?.(error)
        }
      },
      spawn
    )
    const usage = new VibeLiveUsage(
      launch.env?.VIBE_HOME || process.env.VIBE_HOME || join(homedir(), '.vibe'),
      (error) => options.onDiagnostic?.(`Vibe usage could not be saved: ${String(error)}`)
    )
    this.state = new VibeAppServerState(
      usage,
      (method, params) => super.handleNotification(method, params),
      (error) => this.peer.close(error)
    )
    const send = this.requestVibe.bind(this)
    const request: VibeRequest = (...args) => this.state.permissions.request(send, ...args)
    this.calls = new VibeAppServerCalls(
      this.state,
      request,
      options,
      () => this.peer.notify('initialized', {}),
      (method, params) => this.handleNotification(method, params)
    )
    this.controls = new VibeAppServerControls(this.state, request, () => this.initialize())
  }
  protected override async call<T>(
    method: string,
    value: unknown,
    schema: z.ZodType<T>,
    received?: (response: T) => void,
    timeoutMs: number | null = null,
    options?: AcpSessionCallOptions
  ): Promise<T> {
    const settle = settleAcpSessionCall(
      method,
      schema,
      this.options.onAuthAnswered,
      received,
      options?.rejected
    )
    let response: unknown
    try {
      response = await this.calls.call(method, vibeObject(value), timeoutMs)
    } catch (error) {
      return settle({ error: error instanceof Error ? error : new Error(String(error)) })
    }
    return settle({ value: response })
  }
  get turnCancelRefusal(): string | undefined {
    return this.calls.turnCancelRefusal
  }

  override async cancel(options?: Parameters<AcpAgentConnection['cancel']>[0]): Promise<void> {
    await this.calls.cancel(options?.endsSession)
  }

  override closeSession = async (sessionId: string): Promise<unknown> => {
    if (sessionId !== this.state.session.id) {
      const turn = this.state.activeTurns.get(sessionId)
      if (turn) {
        await this.requestVibe('turn/interrupt', { sessionId, expectedTurnId: turn })
      }
      return {}
    }
    return this.requestVibe('session/stop', { sessionId })
  }
  protected override handleNotification(method: string, params: unknown): void {
    handleVibeNotification(this.state, method, params)
  }
  override requestExtension(method: string, value: unknown, timeoutMs?: number): Promise<unknown> {
    return this.controls.requestExtension(method, value, timeoutMs)
  }
  forkWithMapping = (
    sessionId: string,
    cwd: string,
    throughTurnId?: string,
    signal?: AbortSignal
  ) => this.controls.forkWithMapping(sessionId, cwd, throughTurnId, signal)

  override forkSession(sessionId: string, cwd: string, throughTurnId?: string): Promise<string> {
    return this.controls.forkSession(sessionId, cwd, throughTurnId)
  }
  override requestSessionFreeExtension(
    method: string,
    value: unknown,
    timeoutMs?: number | null
  ): Promise<unknown> {
    return this.controls.requestSessionFreeExtension(method, value, timeoutMs)
  }
  private async requestVibe(
    method: string,
    params: unknown,
    options?: { timeoutMs?: number | null }
  ): Promise<unknown> {
    try {
      const unconfirmed = method === 'runtime/read' ? this.state.unconfirmedModel : undefined
      const reply = await this.peer.request(method, params, options)
      if (
        unconfirmed &&
        unconfirmed === this.state.unconfirmedModel &&
        vibeObject(params).sessionId === this.state.session.id
      ) {
        const runtime = vibeObject(vibeObject(reply).runtime)
        this.state.confirmModel(runtime)
        this.state.update({
          sessionUpdate: 'config_option_update',
          configOptions: this.state.readOptions(runtime)
        })
      }
      return reply
    } catch (error) {
      if (
        error instanceof AcpInvalidResponseError &&
        error.data &&
        typeof error.data === 'object'
      ) {
        const failure = vibeObject(error.data)
        if (typeof failure.code === 'string' && typeof failure.message === 'string') {
          throw new AcpAgentError(
            failure.code === 'unauthorized' ? -32000 : -32603,
            failure.message,
            failure
          )
        }
      }
      throw error
    }
  }

  private callback(
    method: string,
    params: unknown,
    context: AcpRequestContext,
    options: AcpAgentConnectionOptions
  ): Promise<unknown> {
    if (method !== 'callback/call') {
      return Promise.reject(new AcpAgentError(-32601, `Unsupported Vibe callback: ${method}`))
    }
    return answerVibeCallback(
      vibeObject(vibeObject(params).callback),
      vibeString(this.state.session.id),
      context,
      options,
      (method, params) => this.requestVibe(method, params)
    )
  }
  override async close(error?: Error): Promise<boolean> {
    this.state.endPending(error ?? new AcpConnectionClosedError())
    try {
      return await super.close(error)
    } finally {
      await this.state.usage.dispose()
    }
  }
}

export const connectVibeAppServer = (
  launch: ProviderProcessLaunch,
  options: AcpAgentConnectionOptions
): VibeAppServerConnection => new VibeAppServerConnection(launch, options)
