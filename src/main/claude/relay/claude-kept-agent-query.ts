import { randomBytes } from 'node:crypto'
import type { Query } from '@anthropic-ai/claude-agent-sdk'
import {
  CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS,
  ClaudeControlRequestTimeoutError,
  QUERY_CLOSED_MESSAGE,
  type ClaudeControlQuery
} from '../sdk-transport/claude-agent-sdk-control-requests'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { errorMessage } from '../../../shared/errors/error-message'

type ControlAnswer = { subtype?: unknown; response?: unknown; error?: unknown }
type ControlRequest = Record<string, unknown> & { subtype: string }
type RequestOptions = { signal?: AbortSignal }
type PendingControl = {
  subtype: string
  dispose: () => void
  resolve: (answer: ControlAnswer) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const MAX_PENDING_CONTROL_REQUESTS = 256

class ClaudeControlTransportError extends Error {
  readonly errorClass = 'ClaudeControlTransport'

  constructor(cause: unknown) {
    super(errorMessage(cause), { cause })
    this.name = 'ClaudeControlTransportError'
  }
}

function responseField(answer: ControlAnswer, key: string): unknown {
  return isPlainRecord(answer.response) ? answer.response[key] : undefined
}

type Initialization = Awaited<ReturnType<Query['initializationResult']>>

/**
 * The SDK query's control requests for a Claude agent that kept running while Orca was closed,
 * written over the relay in the SDK's exact wire shape (the contract test pins each against the
 * SDK). Answers arrive as `control_response` lines through `observe`.
 */
class ClaudeKeptAgentControlMethods implements ClaudeControlQuery {
  constructor(
    private readonly sendControl: ClaudeKeptAgentControlMethods['request'],
    private readonly initialization: Promise<Initialization>
  ) {}

  initializationResult(): ReturnType<Query['initializationResult']> {
    return this.initialization
  }

  /** A raw control request, as the SDK's query sends one it has no method for (`mcp_call`). */
  request(request: ControlRequest, options?: RequestOptions): Promise<ControlAnswer> {
    return this.sendControl(request, options)
  }

  async supportedModels(): ReturnType<Query['supportedModels']> {
    return (await this.initialization).models
  }

  async interrupt(options?: { cancelQueued?: boolean }) {
    const answer = await this.sendControl({
      subtype: 'interrupt',
      ...(options?.cancelQueued === true ? { cancel_queued: true } : {})
    })
    const stillQueued = responseField(answer, 'still_queued')
    if (!Array.isArray(stillQueued)) {
      return undefined
    }
    const cancelled = responseField(answer, 'cancelled')
    const strings = (values: unknown[]) =>
      values.filter((value): value is string => typeof value === 'string')
    return {
      still_queued: strings(stillQueued),
      ...(Array.isArray(cancelled) ? { cancelled: strings(cancelled) } : {})
    }
  }

  async setPermissionMode(
    mode: Parameters<Query['setPermissionMode']>[0]
  ): ReturnType<Query['setPermissionMode']> {
    const answer = await this.sendControl({ subtype: 'set_permission_mode', mode })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's own answer, returned as the SDK returns it.
    return answer.response as Awaited<ReturnType<Query['setPermissionMode']>>
  }

  async setModel(model?: string): Promise<void> {
    await this.sendControl({ subtype: 'set_model', model })
  }

  async applyFlagSettings(settings: Parameters<Query['applyFlagSettings']>[0]): Promise<void> {
    await this.sendControl({ subtype: 'apply_flag_settings', settings })
  }

  async stopTask(taskId: string): Promise<void> {
    await this.sendControl({ subtype: 'stop_task', task_id: taskId })
  }

  async backgroundTasks(toolUseId: string): Promise<boolean> {
    const answer = await this.sendControl({ subtype: 'background_tasks', tool_use_id: toolUseId })
    const backgrounded = responseField(answer, 'backgrounded')
    return typeof backgrounded === 'boolean' ? backgrounded : true
  }

  async getSettings(): Promise<unknown> {
    return (await this.sendControl({ subtype: 'get_settings' })).response
  }

  async getContextUsage(
    options?: Parameters<Query['getContextUsage']>[0]
  ): ReturnType<Query['getContextUsage']> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's own answer, returned as the SDK returns it.
    return (await this.sendControl({ subtype: 'get_context_usage', ...options }))
      .response as Awaited<ReturnType<Query['getContextUsage']>>
  }

  async mcpServerStatus(): ReturnType<Query['mcpServerStatus']> {
    const servers = responseField(await this.sendControl({ subtype: 'mcp_status' }), 'mcpServers')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's own server list, returned as the SDK returns it.
    return (Array.isArray(servers) ? servers : []) as Awaited<ReturnType<Query['mcpServerStatus']>>
  }

  async reconnectMcpServer(serverName: string): Promise<void> {
    await this.sendControl({ subtype: 'mcp_reconnect', serverName })
  }

  async toggleMcpServer(serverName: string, enabled: boolean): Promise<void> {
    await this.sendControl({ subtype: 'mcp_toggle', serverName, enabled })
  }

  async readMcpResource(serverName: string, uri: string): ReturnType<Query['readMcpResource']> {
    const contents = responseField(
      await this.sendControl({ subtype: 'mcp_read_resource', serverName, uri }),
      'contents'
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's own reply, returned as the SDK returns it.
    return { contents: Array.isArray(contents) ? contents : [] } as Awaited<
      ReturnType<Query['readMcpResource']>
    >
  }

  async mcpAuthenticate(serverName: string, redirectUri?: string): Promise<unknown> {
    return (await this.sendControl({ subtype: 'mcp_authenticate', serverName, redirectUri }))
      .response
  }

  async mcpSubmitOAuthCallbackUrl(serverName: string, callbackUrl: string): Promise<unknown> {
    return (await this.sendControl({ subtype: 'mcp_oauth_callback_url', serverName, callbackUrl }))
      .response
  }

  async renameSession(title: string, sessionId: string): Promise<void> {
    await this.sendControl({
      subtype: 'rename_session',
      title,
      source: 'host',
      session_id: sessionId
    })
  }

  async setPromptSuggestionsPaused(paused: boolean): Promise<void> {
    await this.sendControl({ subtype: 'set_prompt_suggestions_paused', paused })
  }

  async cancelAsyncMessage(uuid: string): Promise<unknown> {
    const answer = await this.sendControl({ subtype: 'cancel_async_message', message_uuid: uuid })
    return responseField(answer, 'cancelled')
  }
}

export class ClaudeKeptAgentQuery extends ClaudeKeptAgentControlMethods {
  private readonly pending = new Map<string, PendingControl>()
  private writesInFlight = 0
  private closed: Error | null = null

  constructor(
    private readonly write: (line: string) => Promise<void>,
    /** The kept agent's answer to the first app's `initialize`. */
    initialization: unknown
  ) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's own initialize answer, which the SDK returns as is.
    super(
      (request, options) => this.request(request, options),
      Promise.resolve(initialization as Initialization)
    )
  }

  withControlRequestTimeout(timeoutMs: number): ClaudeControlQuery {
    return new ClaudeKeptAgentControlMethods(
      (request, options) => this.request(request, options, timeoutMs),
      this.initializationResult()
    )
  }

  /** True for the answer to a request this query is waiting on (cheap test first). */
  answers(line: string): boolean {
    return this.pendingAnswer(line) !== undefined
  }

  observePausedMcp(line: string): void {
    const answer = this.pendingAnswer(line)
    if (answer?.subtype === 'mcp_status' || answer?.subtype === 'mcp_call') {
      this.observe(answer.message)
    }
  }

  private pendingAnswer(line: string) {
    if (this.pending.size === 0 || !line.includes('control_response')) {
      return undefined
    }
    try {
      const message: unknown = JSON.parse(line)
      if (
        !isPlainRecord(message) ||
        message.type !== 'control_response' ||
        !isPlainRecord(message.response)
      ) {
        return undefined
      }
      const id = message.response.request_id
      const pending = typeof id === 'string' ? this.pending.get(id) : undefined
      return pending && { message, subtype: pending.subtype }
    } catch {
      return undefined
    }
  }

  /** Consume control responses, including late answers and replies to a previous app. */
  observe(message: Record<string, unknown>): boolean {
    if (message.type !== 'control_response' || !isPlainRecord(message.response)) {
      return false
    }
    const answer = message.response
    const waiter =
      typeof answer.request_id === 'string' ? this.takePending(answer.request_id) : undefined
    if (answer.subtype === 'success') {
      waiter?.resolve(answer)
    } else if (waiter) {
      waiter.reject(new Error(typeof answer.error === 'string' ? answer.error : 'request failed'))
    }
    return true
  }

  /** The agent ended: every unanswered request fails as the SDK's closed query does. */
  close(): void {
    const closed = (this.closed ??= new Error(QUERY_CLOSED_MESSAGE))
    for (const id of this.pending.keys()) {
      this.takePending(id)?.reject(closed)
    }
  }

  private takePending(id: string): PendingControl | undefined {
    const waiter = this.pending.get(id)
    if (waiter) {
      this.pending.delete(id)
      clearTimeout(waiter.timer)
      waiter.dispose()
    }
    return waiter
  }

  request(
    request: ControlRequest,
    { signal }: RequestOptions = {},
    timeoutMs = CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS
  ): Promise<ControlAnswer> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason)
    }
    if (this.closed) {
      return Promise.reject(this.closed)
    }
    // A deadline retires the waiter, but a queued relay write can still be holding its buffer.
    if (
      this.pending.size >= MAX_PENDING_CONTROL_REQUESTS ||
      this.writesInFlight >= MAX_PENDING_CONTROL_REQUESTS
    ) {
      return Promise.reject(
        new ClaudeControlTransportError('Too many pending Claude control requests')
      )
    }
    const { subtype } = request
    return new Promise((resolve, reject) => {
      const id = randomBytes(8).toString('hex')
      let line: string
      try {
        line = JSON.stringify({ request_id: id, type: 'control_request', request })
      } catch (error) {
        reject(new ClaudeControlTransportError(error))
        return
      }
      const timer = setTimeout(() => {
        this.takePending(id)?.reject(new ClaudeControlRequestTimeoutError(subtype))
      }, timeoutMs)
      timer.unref?.()
      const cancel = () => {
        this.takePending(id)?.reject(signal?.reason)
        void this.write(
          `${JSON.stringify({ type: 'control_cancel_request', request_id: id })}\n`
        ).catch(() => {})
      }
      this.pending.set(id, {
        subtype,
        resolve,
        reject,
        timer,
        dispose: () => signal?.removeEventListener('abort', cancel)
      })
      signal?.addEventListener('abort', cancel, { once: true })

      const failWrite = (error: unknown): void => {
        this.writesInFlight--
        this.takePending(id)?.reject(new ClaudeControlTransportError(error))
      }
      this.writesInFlight++
      try {
        void this.write(`${line}\n`).then(() => {
          this.writesInFlight--
        }, failWrite)
      } catch (error) {
        failWrite(error)
      }
    })
  }
}
