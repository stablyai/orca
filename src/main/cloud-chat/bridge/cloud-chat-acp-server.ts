import { randomUUID } from 'node:crypto'
import { errorMessage } from '#shared/errors/error-message'
import type { CloudChatThread } from './cloud-chat-thread'
import type { CloudChatThreadStore } from './cloud-chat-thread-store'
import {
  CLOUD_CHAT_BUSY_ERROR_NAME,
  CLOUD_CHAT_USAGE_LIMIT_ERROR_NAME
} from './cloud-chat-error-names'
import {
  CloudChatTurnError,
  type CloudChatTurnErrorKind,
  type CloudChatTurn,
  type StartCloudChatTurn
} from './cloud-chat-turn'

const ACP_PROTOCOL_VERSION = 1
const INVALID_PARAMS = -32602
const METHOD_NOT_FOUND = -32601
const INTERNAL_ERROR = -32603
const AUTH_REQUIRED = -32000

const NEW_THREAD: Readonly<CloudChatThread> = {
  threadId: null,
  readTo: null,
  unsettled: false,
  end: null,
  stoppedStart: null
}

const ERROR_NAME: Partial<Record<CloudChatTurnErrorKind, string>> = {
  busy: CLOUD_CHAT_BUSY_ERROR_NAME,
  'usage-limit': CLOUD_CHAT_USAGE_LIMIT_ERROR_NAME
}

class RequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
  }
}

type JsonObject = Record<string, unknown>

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The cloud can't read this computer, so a linked file is named rather than sent. */
function promptText(prompt: unknown): string {
  const blocks = Array.isArray(prompt) ? prompt.filter(isObject) : []
  if (blocks.some((block) => block.type === 'image')) {
    throw new RequestError(
      INVALID_PARAMS,
      "Cloud chats can't take images yet. Remove the image and send the message again."
    )
  }
  return blocks
    .map((block) => {
      const { resource } = block
      if (block.type === 'text' && typeof block.text === 'string') {
        return block.text
      }
      if (block.type === 'resource_link' && typeof block.uri === 'string') {
        return block.uri
      }
      return block.type === 'resource' && isObject(resource) && typeof resource.text === 'string'
        ? resource.text
        : ''
    })
    .filter(Boolean)
    .join('\n\n')
}

/** The person stopped `stopped`, and its session may exist all the same: context, not a second order. */
function withStoppedStart(stopped: string, message: string): string {
  return `I stopped my earlier message before you answered. It is here for context only, so don't start on it unless I ask for it below:\n\n${stopped}\n\nMy message now:\n\n${message}`
}

/** Speaks ACP to Orca for a vendor whose cloud is only reachable through its CLI. */
export class CloudChatAcpServer {
  private sessionId: string | null = null
  /** Ahead of the saved one while the disk can't be written. */
  private thread: CloudChatThread = { ...NEW_THREAD }
  private turn: CloudChatTurn | null = null

  constructor(
    private readonly deps: {
      startTurn: StartCloudChatTurn
      threads: CloudChatThreadStore
      send(message: JsonObject): void
    }
  ) {}

  /** Handles one line from Orca; a request is always answered. */
  async receive(line: string): Promise<void> {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (!isObject(message) || typeof message.method !== 'string') {
      return
    }
    const params = isObject(message.params) ? message.params : {}
    if (message.id === undefined) {
      if (message.method === 'session/cancel' && params.sessionId === this.sessionId) {
        this.turn?.stop()
      }
      return
    }
    const reply = { jsonrpc: '2.0', id: message.id }
    try {
      this.deps.send({ ...reply, result: await this.answer(message.method, params) })
    } catch (error) {
      const code = error instanceof RequestError ? error.code : INTERNAL_ERROR
      const data = error instanceof RequestError ? error.data : undefined
      this.deps.send({
        ...reply,
        error: {
          code,
          message: errorMessage(error),
          ...(data === undefined ? {} : { data })
        }
      })
    }
  }

  /** Stops a running turn and resolves once its CLI is done with it. */
  async shutdown(): Promise<void> {
    const { turn } = this
    turn?.stop()
    await turn?.ended.catch(() => undefined)
  }

  private async answer(method: string, params: JsonObject): Promise<JsonObject> {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {
            // Taken only to refuse them: otherwise Orca sends a path on this computer in their place.
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
            sessionCapabilities: { resume: {} }
          }
        }
      case 'session/new':
        this.sessionId = randomUUID()
        this.thread = { ...NEW_THREAD }
        this.deps.threads.write(this.sessionId, this.thread)
        return { sessionId: this.sessionId }
      case 'session/resume':
        return this.resume(params.sessionId)
      case 'session/prompt':
        return this.prompt(params)
      default:
        throw new RequestError(METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
  }

  private resume(sessionId: unknown): JsonObject {
    const thread = typeof sessionId === 'string' ? this.deps.threads.read(sessionId) : null
    if (typeof sessionId !== 'string' || !thread) {
      throw new RequestError(INVALID_PARAMS, 'Session not found')
    }
    this.sessionId = sessionId
    this.thread = thread
    return {}
  }

  private async prompt(params: JsonObject): Promise<JsonObject> {
    const { sessionId } = this
    if (!sessionId || params.sessionId !== sessionId) {
      throw new RequestError(INVALID_PARAMS, 'Session not found')
    }
    if (this.turn) {
      throw new RequestError(INVALID_PARAMS, 'A turn is already running')
    }
    const message = promptText(params.prompt)
    if (!message.trim()) {
      throw new RequestError(INVALID_PARAMS, 'The message has no text')
    }
    const turnId = randomUUID()
    const update = (value: JsonObject): void =>
      this.deps.send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: value }
      })
    const { threadId, readTo, unsettled, stoppedStart } = this.thread
    const sending: CloudChatThread = {
      ...this.thread,
      unsettled: true,
      end: null,
      stoppedStart: threadId ? null : [stoppedStart, message].filter(Boolean).join('\n\n')
    }
    // Saved before Stop can be pressed, so that stopping never waits for the disk. If it can't be
    // saved, nothing is sent.
    this.deps.threads.write(sessionId, sending)
    this.thread = sending
    let saveError: unknown = null
    // The cloud already works on the message, so a disk that fails now must not end the turn.
    const save = (change: Partial<CloudChatThread>): void => {
      this.thread = { ...this.thread, ...change }
      try {
        this.deps.threads.write(sessionId, this.thread)
        saveError = null
      } catch (error) {
        saveError = error
      }
    }
    const turn = this.deps.startTurn({
      threadId,
      readTo,
      unsettled,
      text: stoppedStart ? withStoppedStart(stoppedStart, message) : message,
      onThread: (started) => save({ threadId: started, stoppedStart: null }),
      onRead: (reached) => save({ readTo: reached }),
      // The vendor numbers messages and tools per turn.
      onMessage: (reply) =>
        update({
          sessionUpdate: 'agent_message_chunk',
          messageId: `${turnId}:${reply.id}`,
          content: { type: 'text', text: reply.text }
        }),
      onTool: ({ id, title, kind, input }) =>
        update({
          sessionUpdate: 'tool_call',
          toolCallId: `${turnId}:${id}`,
          title,
          kind,
          status: 'completed',
          rawInput: input
        })
    })
    this.turn = turn
    try {
      const end = await turn.ended
      save({ end, ...(end === 'completed' || end === 'question' ? { unsettled: false } : {}) })
      return { stopReason: end === 'stopped' ? 'cancelled' : 'end_turn' }
    } catch (error) {
      if (!this.thread.threadId) {
        // Orca offers to send a failed message again.
        save({ stoppedStart })
      }
      if (!(error instanceof CloudChatTurnError)) {
        throw error
      }
      throw new RequestError(
        error.kind === 'signed-out' ? AUTH_REQUIRED : INTERNAL_ERROR,
        error.message,
        ERROR_NAME[error.kind] && { errorName: ERROR_NAME[error.kind] }
      )
    } finally {
      this.turn = null
      if (saveError !== null) {
        save({})
      }
      if (saveError !== null && this.thread.threadId) {
        update({
          sessionUpdate: 'agent_message_chunk',
          messageId: `${turnId}:unsaved`,
          content: {
            type: 'text',
            text: `Orca couldn't save which cloud session this chat uses (${errorMessage(saveError)}). Once that is fixed, send another message before you restart Orca, or this chat loses the session. Its ID is ${this.thread.threadId}.`
          }
        })
      }
    }
  }
}
