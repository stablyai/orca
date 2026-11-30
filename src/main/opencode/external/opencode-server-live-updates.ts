import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpAgentConnectionOptions } from '../../acp/process/acp-agent-connection'
import type { SessionUpdate } from '../../acp/generated/acp-protocol.generated'
import { AcpAgentError } from '../../acp/transport/acp-errors'
import { redactString } from '../../../shared/observability/redactor'
import type { OpenCodeActivePrompt } from './opencode-server-connection'
import type { OpenCodeServerHttp } from './opencode-server-http'
import {
  openCodeMessage,
  openCodeMessageText,
  openCodeServerEvent,
  openCodeToolResult
} from './opencode-server-updates'
import { externalOpenCodeForm, externalOpenCodePermission } from './opencode-server-permission'

const MAX_BOOTSTRAP_EVENTS = 16_384
const MAX_BOOTSTRAP_BYTES = 16 * 1024 * 1024
type OpenCodeEvent = z.infer<typeof openCodeServerEvent>
type NativeTurnState = 'started' | 'end_turn' | 'cancelled' | 'error'

const structuredError = lazyZodSchema(() =>
  z.object({
    type: z.string(),
    message: z.string(),
    status: z.number().optional()
  })
)
export class OpenCodeLiveUpdates {
  private readonly pendingRequests = new Set<string>()
  private buffered: OpenCodeEvent[] | null = []
  private bufferedBytes = 0
  private readonly observedMessages = new Set<string>()
  private readonly replayedMessages = new Set<string>()
  private executionTurn?: string
  private readonly rendered = new Map<string, string>()

  constructor(
    private readonly http: OpenCodeServerHttp,
    private readonly signal: AbortSignal,
    private readonly client: AcpAgentConnectionOptions,
    private readonly sessionId: () => string | undefined,
    private readonly activePrompt: () => OpenCodeActivePrompt | undefined,
    private readonly emit: (id: string, update: SessionUpdate) => void,
    private readonly execution: (id: string, turn: string, state: NativeTurnState) => void
  ) {}

  event(raw: unknown): void {
    const event = openCodeServerEvent.safeParse(raw).data
    const id = this.sessionId()
    if (!event || !id || (event.data.sessionID !== id && event.type !== 'form.created')) {
      return
    }
    if (this.buffered) {
      const { assistantMessageID, inboxID } = event.data
      const messageId = assistantMessageID ?? inboxID
      if (typeof messageId === 'string') {
        this.observedMessages.add(messageId)
      }
      this.bufferedBytes += Buffer.byteLength(JSON.stringify(raw))
      if (
        this.buffered.length >= MAX_BOOTSTRAP_EVENTS ||
        this.bufferedBytes > MAX_BOOTSTRAP_BYTES
      ) {
        throw new Error('OpenCode server sent too many events while loading history')
      }
      this.buffered.push(event)
      return
    }
    this.deliver(id, event)
  }

  includeInHistory(message: z.infer<typeof openCodeMessage>): boolean {
    if (this.observedMessages.has(message.id)) {
      return false
    }
    this.replayedMessages.add(message.id)
    return true
  }

  begin(): void {
    const id = this.sessionId()
    const pending = this.buffered
    this.buffered = null
    if (id && pending) {
      for (const event of pending) {
        this.deliver(id, event)
      }
    }
    this.observedMessages.clear()
    this.replayedMessages.clear()
  }

  private deliver(id: string, event: OpenCodeEvent): void {
    const { data, type } = event
    const run = this.activePrompt()
    const messageId = data.assistantMessageID ?? data.inboxID
    if (typeof messageId === 'string' && this.replayedMessages.has(messageId)) {
      return
    }
    const context = {
      id,
      signal: this.signal,
      options: this.client,
      http: this.http
    }
    switch (type) {
      case 'session.inbox.delivered':
        if (run && run.id === data.inboxID) {
          run.delivered = true
          if (run.turn) {
            this.finishOtherExecution(id, 'end_turn')
            this.execution(id, run.turn, 'started')
          }
        } else if (typeof data.inboxID === 'string') {
          const turn = this.executionTurn ?? `openCode:${data.inboxID}`
          if (!run?.delivered && !this.executionTurn) {
            this.executionTurn = turn
            this.execution(id, turn, 'started')
          }
          void this.readExternalInput(id, data.inboxID, run?.delivered ? (run.turn ?? turn) : turn)
        }
        break
      case 'session.inbox.cancelled':
        if (run && run.id === data.inboxID) {
          run.completion.resolve({ stopReason: 'cancelled' })
        }
        break
      case 'session.text.delta':
      case 'session.text.ended':
      case 'session.reasoning.delta':
      case 'session.reasoning.ended':
        this.emitText(id, type, data)
        break
      case 'session.tool.input.started':
        if (typeof data.id === 'string' && typeof data.name === 'string') {
          this.emit(id, {
            sessionUpdate: 'tool_call',
            toolCallId: data.id,
            title: data.name,
            kind: 'other',
            status: 'pending'
          })
        }
        break
      case 'session.tool.called':
        if (typeof data.id === 'string') {
          this.emit(id, {
            sessionUpdate: 'tool_call_update',
            toolCallId: data.id,
            rawInput: data.input,
            status: 'in_progress'
          })
        }
        break
      case 'session.tool.success':
      case 'session.tool.failed':
        if (typeof data.id === 'string') {
          this.emit(
            id,
            openCodeToolResult(
              data.id,
              type === 'session.tool.success' ? 'completed' : 'failed',
              data.content,
              data.metadata
            )
          )
        }
        break
      case 'permission.asked':
        this.trackRequest(data.id, () => externalOpenCodePermission(context, data))
        break
      case 'form.created': {
        const form = z.object({ id: z.string(), sessionID: z.literal(id) }).safeParse(data.form)
        if (form.success) {
          this.trackRequest(form.data.id, () => externalOpenCodeForm(context, data.form))
        }
        break
      }
      case 'session.execution.succeeded':
      case 'session.execution.interrupted':
      case 'session.execution.failed': {
        this.rendered.clear()
        const reason =
          type === 'session.execution.succeeded'
            ? 'end_turn'
            : type === 'session.execution.interrupted'
              ? 'cancelled'
              : 'error'
        this.finishOtherExecution(id, reason)
        if (!run?.delivered) {
          break
        }
        if (type === 'session.execution.failed') {
          const error = structuredError.safeParse(data.error).data
          run.completion.reject(
            new AcpAgentError(
              -32603,
              error ? redactString(error.message) : 'OpenCode did not complete the prompt',
              { service: 'session', errorName: error?.type, status: error?.status }
            )
          )
        } else {
          run.completion.resolve({
            stopReason: type === 'session.execution.succeeded' ? 'end_turn' : 'cancelled'
          })
        }
        break
      }
    }
  }

  private finishOtherExecution(id: string, state: Exclude<NativeTurnState, 'started'>): void {
    if (this.executionTurn) {
      this.execution(id, this.executionTurn, state)
      this.executionTurn = undefined
    }
  }

  private async readExternalInput(
    sessionId: string,
    messageId: string,
    turn: string
  ): Promise<void> {
    if (!/^msg_[A-Za-z0-9_-]+$/.test(messageId)) {
      return
    }
    try {
      const value = await this.http.json('GET', `/api/session/${sessionId}/message/${messageId}`)
      const message = openCodeMessage.safeParse(value).data
      if (message?.id === messageId && message.type === 'user' && message.text !== undefined) {
        this.emit(sessionId, {
          ...openCodeMessageText('user', message.id, message.text),
          _meta: { 'opencode/external-turn': turn }
        })
      }
    } catch {
      this.client.onDiagnostic?.('Could not read the OpenCode message after its delivery')
    }
  }

  private trackRequest(id: unknown, ask: () => Promise<void>): void {
    if (typeof id !== 'string' || this.pendingRequests.has(id)) {
      return
    }
    this.pendingRequests.add(id)
    void ask()
      .catch(() => this.client.onDiagnostic?.('Could not answer the OpenCode server request'))
      .finally(() => this.pendingRequests.delete(id))
  }

  private emitText(sessionId: string, type: string, payload: unknown): void {
    const data = z
      .object({
        assistantMessageID: z.string(),
        ordinal: z.number().int(),
        delta: z.string().optional(),
        text: z.string().optional()
      })
      .safeParse(payload).data
    if (!data) {
      return
    }
    const part = type.startsWith('session.reasoning.') ? 'reasoning' : 'text'
    const key = `${part}:${data.assistantMessageID}:${data.ordinal}`
    const previous = this.rendered.get(key) ?? ''
    const delta =
      data.delta ?? (data.text?.startsWith(previous) ? data.text.slice(previous.length) : '')
    if (delta) {
      this.emit(sessionId, openCodeMessageText(part, data.assistantMessageID, delta, data.ordinal))
    }
    if (data.text === undefined) {
      this.rendered.set(key, previous + delta)
    } else {
      this.rendered.delete(key)
    }
  }
}
