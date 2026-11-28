import { PassThrough } from 'node:stream'
import { z } from 'zod'
import { AcpSessionRuntime } from '../../acp/protocol/acp-session-runtime'
import type { AcpAgentConnectionOptions } from '../../acp/process/acp-agent-connection'
import type { AcpStructuredConnection } from '../../acp/process/acp-structured-connection'
import type {
  PromptRequest,
  PromptResponse,
  SessionUpdate
} from '../../acp/generated/acp-protocol.generated'
import { AcpAgentError, AcpConnectionClosedError } from '../../acp/transport/acp-errors'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import { nextOpenCodeMessageId } from '../opencode-message-id'
import { OpenCodeServerHttp, readOpenCodeServerEvents } from './opencode-server-http'
import {
  openCodeServerSession,
  openCodePromptInput,
  type openCodeServerModel
} from './opencode-server-updates'
import { readOpenCodeServerHistory, readOpenCodeServerModelState } from './opencode-server-data'
import { OpenCodeLiveUpdates } from './opencode-server-live-updates'

const DETACHED: ProviderProcessExit = { code: null, signal: null, processless: true }
type Session = z.infer<typeof openCodeServerSession>
type Model = z.infer<typeof openCodeServerModel>
export type OpenCodeActivePrompt = {
  id: string
  turn?: string
  delivered: boolean
  completion: PromiseWithResolvers<PromptResponse>
}

export class ExternalOpenCodeConnection
  extends AcpSessionRuntime
  implements AcpStructuredConnection
{
  readonly transport = 'external'
  readonly spawned = Promise.resolve()
  readonly pid = undefined
  readonly spawnAbsence = null
  readonly processTreeUnproven = false
  private readonly controller = new AbortController()
  private readonly http: OpenCodeServerHttp
  private readonly live: OpenCodeLiveUpdates
  private readonly disconnectListeners = new Set<
    (exit: ProviderProcessExit, requested?: boolean, lost?: Error) => void
  >()
  private session?: Session
  private promptRun?: OpenCodeActivePrompt
  private reading?: PromiseWithResolvers<void>
  private requested = false
  private failure?: Error
  private stream?: Promise<void>

  constructor(
    url: string,
    environment: NodeJS.ProcessEnv,
    private readonly client: AcpAgentConnectionOptions
  ) {
    super(new PassThrough(), new PassThrough(), { ...client, onClose: undefined })
    this.http = new OpenCodeServerHttp(url, environment, this.controller.signal)
    this.live = new OpenCodeLiveUpdates(
      this.http,
      this.controller.signal,
      client,
      () => this.session?.id,
      () => this.promptRun,
      (id, update) => this.emit(id, update),
      (sessionId, turn, state) =>
        this.handleNotification('opencode/session/execution', { sessionId, turn, state })
    )
  }

  get exited(): boolean {
    return this.controller.signal.aborted
  }

  get exitStatus(): ProviderProcessExit | null {
    return this.exited ? DETACHED : null
  }

  stderrTail(): string {
    return this.failure?.message ?? ''
  }

  onExit(listener: (exit: ProviderProcessExit, requested?: boolean, lost?: Error) => void): void {
    if (this.exited) {
      listener(DETACHED, this.requested, this.failure)
    } else {
      this.disconnectListeners.add(listener)
    }
  }

  pauseReading(): void {
    this.reading ??= Promise.withResolvers<void>()
  }

  resumeReading(): void {
    this.reading?.resolve()
    this.reading = undefined
  }

  async close(): Promise<boolean> {
    this.requested = true
    this.detach()
    await this.stream
    return true
  }

  private detach(error?: Error): void {
    if (this.exited) {
      return
    }
    this.failure = error
    const closed = new AcpConnectionClosedError('OpenCode server connection closed')
    this.controller.abort(closed)
    this.resumeReading()
    this.promptRun?.completion.reject(closed)
    super.close(error ?? closed)
    if (error) {
      this.client.onClose?.(error)
    }
    for (const listener of this.disconnectListeners) {
      listener(DETACHED, this.requested, error)
    }
    this.disconnectListeners.clear()
    this.client.onExit?.(error ?? closed, { expected: this.requested, exit: DETACHED })
  }

  private emit(sessionId: string, update: SessionUpdate, metadata?: Record<string, unknown>): void {
    if (!this.exited) {
      this.handleNotification('session/update', { sessionId, update, _meta: metadata })
    }
  }

  private current(): Session {
    if (!this.session) {
      throw new Error('The OpenCode server session has not opened')
    }
    return this.session
  }

  override async prompt(
    prompt: PromptRequest['prompt'],
    meta?: PromptRequest['_meta']
  ): Promise<PromptResponse> {
    const input = openCodePromptInput(prompt)
    const turn = typeof meta?.promptId === 'string' ? meta.promptId : undefined
    return input.text.trim() === '/compact' && !input.files
      ? this.send('compact', {}, turn)
      : this.send('prompt', input, turn)
  }

  private async send(
    operation: 'prompt' | 'compact',
    payload: Record<string, unknown>,
    turn: string | undefined
  ): Promise<PromptResponse> {
    const { id } = this.current()
    if (this.promptRun) {
      throw new AcpAgentError(-32603, 'OpenCode already has a prompt running from this chat')
    }
    const run: OpenCodeActivePrompt = {
      id: nextOpenCodeMessageId(),
      turn,
      delivered: false,
      completion: Promise.withResolvers<PromptResponse>()
    }
    void run.completion.promise.catch(() => {})
    this.promptRun = run
    try {
      const answer = await this.http.json('POST', `/api/session/${id}/${operation}`, {
        ...payload,
        id: run.id,
        delivery: 'queue'
      })
      if (!z.object({ id: z.literal(run.id) }).safeParse(answer).success) {
        throw new Error('The OpenCode server did not confirm this prompt ID')
      }
      return await run.completion.promise
    } finally {
      if (this.promptRun === run) {
        this.promptRun = undefined
      }
    }
  }

  override async cancel(): Promise<void> {
    await this.cancelOwnedQueue()
  }

  async cancelOwnedQueue(): Promise<boolean> {
    const { id } = this.current()
    const run = this.promptRun
    if (!run || run.delivered) {
      return false
    }
    try {
      await this.http.json('DELETE', `/api/session/${id}/inbox/${run.id}`)
    } catch (error) {
      if (error instanceof AcpAgentError && error.code === -32002) {
        return false
      }
      throw error
    }
    run.completion.resolve({ stopReason: 'cancelled' })
    return true
  }

  closeSession = async (): Promise<unknown> => {
    throw new AcpAgentError(-32601, 'Closing another OpenCode session is unavailable')
  }

  listSessions = async (): Promise<unknown> => {
    throw new AcpAgentError(-32601, 'The external OpenCode session does not offer listing here')
  }

  beginLiveUpdates = (): void => this.live.begin()

  private async openSession(cwd: string, requestedId?: string): Promise<unknown> {
    const id = requestedId && openCodeServerSession.shape.id.parse(requestedId)
    const session = openCodeServerSession.parse(
      id
        ? await this.http.json('GET', `/api/session/${id}`)
        : await this.http.json('POST', '/api/session', { location: { directory: cwd } })
    )
    if (id && session.id !== id) {
      throw new Error('OpenCode server responded with a different session ID')
    }
    this.session = session
    const body = await this.http.events()
    this.stream = readOpenCodeServerEvents(
      body,
      (event) => this.live.event(event),
      async () => {
        await this.reading?.promise
        this.controller.signal.throwIfAborted()
      }
    ).catch((error) => {
      if (!this.exited) {
        this.detach(
          error instanceof Error ? error : new Error('OpenCode server event stream failed')
        )
      }
    })
    const models = await readOpenCodeServerModelState(this.http, session)
    if (id) {
      await readOpenCodeServerHistory(
        this.http,
        id,
        (update, metadata) => this.emit(id, update, metadata),
        (message) => this.live.includeInHistory(message)
      )
    }
    return {
      sessionId: session.id,
      models
    }
  }

  private async switchModel(modelId: string): Promise<void> {
    const separator = modelId.indexOf('/')
    const [id, variant] = modelId.slice(separator + 1).split('#')
    if (separator <= 0 || !id) {
      throw new AcpAgentError(-32602, 'OpenCode requires a provider/model selection')
    }
    const model: Model = {
      providerID: modelId.slice(0, separator),
      id,
      ...(variant ? { variant } : {})
    }
    const session = this.current()
    await this.http.json('POST', `/api/session/${session.id}/model`, { model })
    session.model = model
  }

  protected override async call<T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    received?: (response: T) => void
  ): Promise<T> {
    const result = schema.parse(await this.request(method, params))
    received?.(result)
    return result
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    const input = z.looseObject({}).parse(params)
    switch (method) {
      case 'initialize': {
        const { version } = await this.http.info()
        return {
          protocolVersion: 1,
          agentInfo: { name: 'OpenCode', version },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true }
          }
        }
      }
      case 'session/new':
      case 'session/load':
        return this.openSession(
          z.string().parse(input.cwd),
          z.string().optional().parse(input.sessionId)
        )
      case 'session/set_model':
        await this.switchModel(z.string().parse(input.modelId))
        return {}
      default:
        throw new AcpAgentError(-32601, 'The external OpenCode session does not offer this action')
    }
  }
}
