import { botA2aExecutionSupported } from '#shared/bots/bot-a2a-execution-policy'
import { randomUUID } from 'node:crypto'
import { type AgentCard, Message, Role, type SendMessageRequest } from '@a2a-js/sdk'
import type { A2ARequestHandler } from '@a2a-js/sdk/server'
import {
  ContentTypeNotSupportedError,
  RequestMalformedError,
  TaskNotFoundError,
  UnsupportedOperationError,
  PushNotificationNotSupportedError
} from '@a2a-js/sdk/errors'
import {
  a2aDigest,
  BotA2aAdmissionError,
  type BotA2aStore,
  type A2aContext,
  type A2aPublication
} from './bot-a2a-store'

import { botAgentCard } from './bot-a2a-agent-card'

export type A2aExecution = (input: {
  botId: string
  context: A2aContext
  fresh: boolean
  text: string
  history?: { user: string; assistant: string }[]
  wanted: () => boolean
  signal: AbortSignal
}) => Promise<string>

export class BotA2aExecutionRefusal extends Error {
  constructor(readonly reason?: string) {
    super('The agent refused the message before starting a turn')
  }
}

export class BotA2aHandler {
  private readonly pending = new Map<string, { fingerprint: string; promise: Promise<Message> }>()
  private readonly busy = new Set<string>()
  private readonly abort = new AbortController()
  private readonly active = new Map<
    string,
    { clientId: string; wanted: () => boolean; abort: AbortController }
  >()
  private readonly unsubscribe: () => void

  constructor(
    readonly store: BotA2aStore,
    private readonly available: (botId: string) => boolean,
    private readonly execute: A2aExecution,
    private readonly runtimeOf: (botId: string) => string = () => 'claude'
  ) {
    this.unsubscribe = store.onChange(() => this.refreshAuthorization())
  }

  refreshAuthorization(): void {
    for (const entry of this.active.values()) {
      if (!entry.wanted()) {
        entry.abort.abort()
      }
    }
  }

  isAvailable(botId: string): boolean {
    return !this.abort.signal.aborted && this.available(botId)
  }

  agentCard(publication: A2aPublication, name: string): AgentCard {
    return botAgentCard(
      publication,
      name,
      botA2aExecutionSupported(this.runtimeOf(publication.botId))
    )
  }

  stop(): void {
    this.abort.abort()
    this.unsubscribe()
  }

  handler(publication: A2aPublication, clientId: string, name: string): A2ARequestHandler {
    const unsupported = async (): Promise<never> => {
      throw new UnsupportedOperationError()
    }
    const noTask = async (): Promise<never> => {
      throw new TaskNotFoundError()
    }
    const noPush = async (): Promise<never> => {
      throw new PushNotificationNotSupportedError()
    }
    return {
      getAgentCard: async () => this.agentCard(publication, name),
      getAuthenticatedExtendedAgentCard: unsupported,
      sendMessage: (params) => this.send(publication, clientId, params),
      sendMessageStream: () => {
        throw new UnsupportedOperationError()
      },
      getTask: noTask,
      cancelTask: noTask,
      listTasks: async () => ({ tasks: [], nextPageToken: '', pageSize: 0, totalSize: 0 }),
      resubscribe: () => {
        throw new UnsupportedOperationError()
      },
      createTaskPushNotificationConfig: noPush,
      getTaskPushNotificationConfig: noPush,
      listTaskPushNotificationConfigs: noPush,
      deleteTaskPushNotificationConfig: noPush
    }
  }

  private send(
    publication: A2aPublication,
    clientId: string,
    params: SendMessageRequest
  ): Promise<Message> {
    const runtime = this.runtimeOf(publication.botId)
    const wanted = () =>
      this.runtimeOf(publication.botId) === runtime &&
      !this.abort.signal.aborted &&
      this.isAvailable(publication.botId) &&
      this.store.authorized(publication, clientId)
    if (!wanted()) {
      throw new Error('Agent is unavailable')
    }
    const message = params.message
    if (
      !message ||
      message.role !== Role.ROLE_USER ||
      !message.messageId ||
      message.messageId.length > 256 ||
      message.contextId.length > 256 ||
      params.tenant ||
      message.taskId ||
      message.referenceTaskIds.length
    ) {
      throw new RequestMalformedError('Expected a user message with an id and optional contextId')
    }
    if (
      !message.parts.length ||
      message.parts.some(
        (part) =>
          part.content?.$case !== 'text' || (part.mediaType && part.mediaType !== 'text/plain')
      )
    ) {
      throw new ContentTypeNotSupportedError('Only text/plain messages are supported')
    }
    if (params.configuration?.taskPushNotificationConfig) {
      throw new PushNotificationNotSupportedError()
    }
    const modes = params.configuration?.acceptedOutputModes
    if (modes?.length && !modes.includes('text/plain')) {
      throw new ContentTypeNotSupportedError()
    }
    const text = message.parts.map((part) => part.content?.value).join('\n')
    if (!text.trim() || text.length > 32_000) {
      throw new RequestMalformedError('Message must contain 1–32000 characters')
    }
    const key = JSON.stringify([publication.id, clientId, message.messageId])
    const fingerprint = a2aDigest(JSON.stringify([message.contextId, text]))
    const underway = this.pending.get(key)
    if (underway) {
      if (underway.fingerprint !== fingerprint) {
        throw new RequestMalformedError('Message id was already used with different content')
      }
      return underway.promise
    }
    const existing = this.store.receipt(key)
    const reply = (contextId: string, messageId: string, text: string) =>
      Message.fromJSON({ contextId, messageId, role: 'ROLE_AGENT', parts: [{ text }] })
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new RequestMalformedError('Message id was already used with different content')
      }
      if (existing.reply !== undefined) {
        return Promise.resolve(reply(existing.contextId, existing.replyId, existing.reply))
      }
      throw new Error(existing.error ?? 'Execution was interrupted; it will not be repeated')
    }
    if (!botA2aExecutionSupported(runtime)) {
      throw new UnsupportedOperationError(
        'The configured Bot runtime cannot enforce the published reply-only boundary; no other runtime will be used'
      )
    }
    const previous = message.contextId
      ? this.store.context(message.contextId, publication.id, clientId)
      : { id: randomUUID(), sessionId: randomUUID(), publicationId: publication.id, clientId }
    if (!previous) {
      throw new RequestMalformedError('Context is unavailable')
    }
    const switched =
      (previous.runtime ?? 'claude') !== runtime || previous.sessionInterrupted === true
    let fresh = !message.contextId || switched
    const history = switched ? this.store.conversation(previous) : undefined
    let context = {
      ...previous,
      runtime,
      sessionInterrupted: undefined,
      ...(switched ? { sessionId: randomUUID() } : {})
    }
    if (
      this.busy.has(context.id) ||
      [...this.active.values()].filter((entry) => entry.clientId === clientId).length >= 2
    ) {
      throw new Error('Agent is busy; retry later with the same message id')
    }
    const receiptInput = text
    const receipt = {
      key,
      publicationId: publication.id,
      clientId,
      fingerprint,
      contextId: context.id,
      replyId: randomUUID()
    }
    this.busy.add(context.id)
    const abort = new AbortController()
    this.active.set(key, { clientId, wanted, abort })
    let admitted = false
    const execution = this.store
      .admit(context, receipt)
      .then(async () => {
        admitted = true
        const signal = AbortSignal.any([
          this.abort.signal,
          abort.signal,
          AbortSignal.timeout(120_000)
        ])
        const stillWanted = () => !signal.aborted && wanted()
        const execute = async (history: Parameters<A2aExecution>[0]['history']) => ({
          text: await this.execute({
            botId: publication.botId,
            context,
            fresh,
            history,
            text,
            wanted: stillWanted,
            signal
          }),
          stillWanted
        })
        try {
          return await execute(history)
        } catch (error) {
          if (
            fresh ||
            !(error instanceof BotA2aExecutionRefusal) ||
            error.reason !== 'savedConversationMissing'
          ) {
            throw error
          }
          // Startup refused before delivery. The replacement stays provisional until settlement.
          signal.throwIfAborted()
          fresh = true
          context = { ...context, sessionId: randomUUID() }
          return execute(this.store.conversation(previous))
        }
      })
      .then(async ({ text, stillWanted }) => {
        if (!stillWanted()) {
          throw new Error('Access was revoked')
        }
        if (text.length > 64_000) {
          throw new Error('Reply exceeds the supported size')
        }
        await this.store.settle(
          key,
          { reply: text, input: receiptInput },
          undefined,
          context,
          stillWanted
        )
        return reply(context.id, receipt.replyId, text)
      })
      .catch(async (error: unknown) => {
        if (!admitted) {
          if (error instanceof BotA2aAdmissionError) {
            throw error
          }
          console.error('[bot-a2a] failed to persist request admission', error)
          throw new Error('A2A persistence is unavailable; restart the host')
        }
        try {
          await this.store.settle(
            key,
            {
              error: 'Execution did not return an isolated reply; it will not be repeated'
            },
            !message.contextId ? context.id : undefined,
            message.contextId
              ? {
                  ...previous,
                  ...(!fresh && !(error instanceof BotA2aExecutionRefusal)
                    ? { sessionInterrupted: true }
                    : {})
                }
              : undefined
          )
        } catch {
          /* The admitted receipt remains non-replayable. */
        }
        throw new Error('Execution did not return an isolated reply; it will not be repeated')
      })
      .finally(() => {
        this.pending.delete(key)
        this.active.delete(key)
        this.busy.delete(context.id)
      })
    this.pending.set(key, { fingerprint, promise: execution })
    return execution
  }
}
