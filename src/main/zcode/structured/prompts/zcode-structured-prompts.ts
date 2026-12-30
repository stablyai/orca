import { errorMessage } from '#shared/errors/error-message'
import type { AgentSessionPromptResponse } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  zcodeInteractionPresentation,
  type ZcodeSubagentOrigin
} from './zcode-structured-interactions'

// ZCode re-announces unanswered permission/input requests every 1s..10s with the same business
// `requestId` and a new JSON-RPC frame id. Deduplicate by `requestId`, register settlers before
// journal admission (avoiding synchronous-withdrawal hangs), and commit CAS before replying.

type OpenPrompt = {
  key: string
  requestId: string | null
  kind: 'approval' | 'question'
  frameIds: (number | string)[]
  reply: (response: AgentSessionPromptResponse | null) => unknown
  origin?: ZcodeSubagentOrigin
  claimed: boolean
  withdrawn: boolean
  settlers: ((reply: unknown) => void)[]
}

export type ZcodePromptsDeps = {
  providerSessionId: () => string
  applyEvent: (event: ProviderTimelineEvent, onPublished?: () => void) => { dropped?: string }
  isRequestRow: (itemId: string, requestKey: string) => boolean
  admits: () => boolean
  respond: (frameId: number | string, reply: unknown) => void
  onSubagentWaitingChanged?: (origin: ZcodeSubagentOrigin, waiting: boolean) => void
}

export class ZcodeStructuredPrompts {
  private readonly open = new Map<string, OpenPrompt>()
  private readonly byRequestId = new Map<string, OpenPrompt>()

  constructor(private readonly deps: ZcodePromptsDeps) {}

  get size(): number {
    return this.open.size
  }

  handle(method: string, params: unknown, frameId: number | string): Promise<unknown> {
    const presentation = zcodeInteractionPresentation(method, params, this.deps.providerSessionId())
    if (!presentation) {
      throw new Error(`ZCode sent an unsupported interaction request: ${method}`)
    }

    if (presentation.requestId) {
      const existing = this.byRequestId.get(presentation.requestId)
      if (existing && !existing.withdrawn) {
        if (!existing.frameIds.includes(frameId)) {
          existing.frameIds.push(frameId)
        }
        return new Promise((resolve) => {
          existing.settlers.push(resolve)
        })
      }
    }

    if (!this.deps.admits()) {
      const reply = presentation.reply(null)
      this.deps.respond(frameId, reply)
      return Promise.resolve(reply)
    }

    const key = presentation.requestId
      ? `${method}:${presentation.requestId}`
      : `${method}:${String(frameId)}`

    const entry: OpenPrompt = {
      key,
      requestId: presentation.requestId,
      kind: presentation.body.kind,
      frameIds: [frameId],
      reply: presentation.reply,
      ...(presentation.origin ? { origin: presentation.origin } : {}),
      claimed: false,
      withdrawn: false,
      settlers: []
    }

    // Register entry and resolver BEFORE applying to the timeline lane so a synchronous drop
    // or withdrawal cannot drain settlers before this caller subscribes.
    return new Promise((resolve) => {
      entry.settlers.push(resolve)
      this.open.set(key, entry)
      if (entry.requestId) {
        this.byRequestId.set(entry.requestId, entry)
      }
      if (entry.origin) {
        this.deps.onSubagentWaitingChanged?.(entry.origin, true)
      }

      const applied = this.deps.applyEvent({
        type: 'request.open',
        request: key,
        body: presentation.body,
        outlivesTurn: true,
        ...(presentation.producer ? { producer: presentation.producer } : {}),
        join: { thread: this.deps.providerSessionId() },
        onDropped: () => {
          if (!entry.claimed) {
            this.settleEntry(entry, entry.reply(null), true)
          }
        }
      })

      if (applied.dropped && !entry.withdrawn) {
        this.settleEntry(entry, entry.reply(null), true)
      }
    })
  }

  private findByItemId(itemId: string): OpenPrompt | undefined {
    for (const entry of this.open.values()) {
      if (!entry.withdrawn && !entry.claimed && this.deps.isRequestRow(itemId, entry.key)) {
        return entry
      }
    }
    return undefined
  }

  async answer(input: {
    itemId: string
    kind: 'approval' | 'question'
    response: AgentSessionPromptResponse
    commit: () => Promise<void>
    handedOff?: (itemIds: readonly string[]) => void
  }): Promise<void> {
    const entry = this.findByItemId(input.itemId)
    if (!entry) {
      throw new AgentSessionPromptUnavailableError('ZCode prompt is no longer pending')
    }
    if (entry.kind !== input.kind) {
      throw new AgentSessionPromptAnswerRejectedError(
        `ZCode prompt kind mismatch: expected ${entry.kind}, got ${input.kind}`
      )
    }

    let reply: unknown
    try {
      reply = entry.reply(input.response)
    } catch (error) {
      throw new AgentSessionPromptAnswerRejectedError(errorMessage(error))
    }

    entry.claimed = true
    try {
      await input.commit()
    } catch (error) {
      entry.claimed = false
      throw error
    }

    const delivered = !entry.withdrawn
    this.settleEntry(entry, reply, true)
    // Release the timeline hold; withdrawal keeps the committed answer intact.
    this.deps.applyEvent({ type: 'request.withdrawn', request: entry.key })
    if (delivered) {
      input.handedOff?.([input.itemId])
    }
  }

  async dismiss(input: {
    itemId: string
    answer: boolean
    commit: () => Promise<void>
  }): Promise<void> {
    const entry = this.findByItemId(input.itemId)
    if (!entry) {
      throw new AgentSessionPromptUnavailableError('ZCode prompt is no longer pending')
    }
    entry.claimed = true
    try {
      await input.commit()
    } catch (error) {
      entry.claimed = false
      throw error
    }
    this.settleEntry(entry, entry.reply(null), input.answer)
    this.deps.applyEvent({ type: 'request.withdrawn', request: entry.key })
  }

  withdrawByRequestId(requestId: string, cause?: 'turnEnded' | 'agentEnded'): void {
    const entry = this.byRequestId.get(requestId)
    if (!entry || entry.withdrawn) {
      return
    }
    this.deps.applyEvent({
      type: 'request.withdrawn',
      request: entry.key,
      ...(cause ? { cause } : {})
    })
    this.settleEntry(entry, entry.reply(null), false)
  }

  withdrawAll(cause?: 'turnEnded' | 'agentEnded'): void {
    const entries = [...this.open.values()]
    for (const entry of entries) {
      if (entry.withdrawn) {
        continue
      }
      this.deps.applyEvent({
        type: 'request.withdrawn',
        request: entry.key,
        ...(cause ? { cause } : {})
      })
      this.settleEntry(entry, entry.reply(null), true)
    }
  }

  private settleEntry(entry: OpenPrompt, reply: unknown, sendToProvider: boolean): void {
    if (entry.withdrawn) {
      return
    }
    entry.withdrawn = true
    this.open.delete(entry.key)
    if (entry.requestId && this.byRequestId.get(entry.requestId) === entry) {
      this.byRequestId.delete(entry.requestId)
    }
    if (entry.origin) {
      this.deps.onSubagentWaitingChanged?.(entry.origin, false)
    }
    if (sendToProvider) {
      for (const frameId of entry.frameIds) {
        this.deps.respond(frameId, reply)
      }
    }
    for (const settle of entry.settlers.splice(0)) {
      settle(reply)
    }
  }
}
