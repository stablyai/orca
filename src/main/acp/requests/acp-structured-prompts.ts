// Claim requests through journal commit before replying so competing clients cannot answer twice.

import type {
  AgentJournalMessageItem,
  AgentJournalQuestionItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import { AcpRpcError } from '../transport/acp-errors'
import { ACP_FORM_ELICITATION_METHOD } from './acp-form-elicitation'
import { acpUrlElicitationPresentation, isAcpUrlElicitation } from './acp-url-elicitation'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { ProviderTimelineWithdrawalCause } from '../../native-chat/agent-session-timeline/provider-timeline-event'

type OpenRequest = {
  key: string
  presentation: AcpRequestPresentation
  /** Protocol cancellation can answer permissions immediately, even while a claim is saved. */
  permission: boolean
  signal: AbortSignal
  /** The prompt whose end abandons this request on the agent's side. */
  abandonedWithPrompt: string | undefined
  onCommitted: ((response: AgentSessionPromptResponse) => void) | undefined
  claimed: boolean
  /** Deferred withdrawal applies if the claimed answer fails to save. */
  withdrawing: boolean
  settle: (reply: unknown) => void
}

export class AcpStructuredPrompts {
  private readonly open = new Map<string, OpenRequest>()
  private _withdrawalGeneration = 0

  constructor(
    private readonly lane: () => AcpStructuredLane | null,
    /** Allows interactive requests and content from requests that settled immediately. */
    private readonly admits: () => boolean,
    private readonly onQuestionAnswered?: (
      body: AgentJournalQuestionItem,
      response: AgentSessionPromptResponse
    ) => void
  ) {}

  get size(): number {
    return this.open.size
  }

  /** Advances on every Stop, prompt-end withdrawal, or clear so pre-await requests cannot outlive it. */
  get withdrawalGeneration(): number {
    return this._withdrawalGeneration
  }

  /** Appends a non-interactive system notice into the active transcript when the session admits output. */
  emitSystemNotice(key: string, text: string): boolean {
    const lane = this.lane()
    if (!lane || !this.admits()) {
      return false
    }
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'system',
      blocks: [{ type: 'text', text }]
    }
    lane.apply([
      { type: 'item.open', item: key, body },
      { type: 'item.close', item: key, body }
    ])
    return true
  }

  handle(
    method: string,
    params: unknown,
    context: AcpRequestContext,
    options?: {
      decoratePresentation?: (presentation: AcpRequestPresentation) => AcpRequestPresentation
      onCommitted?: (response: AgentSessionPromptResponse) => void
    }
  ): Promise<unknown> {
    const lane = this.lane()
    // No session can show a sign-in page yet; cancelling lets the agent report that sign-in is needed.
    if (
      !lane &&
      context.id !== null &&
      method === ACP_FORM_ELICITATION_METHOD &&
      isAcpUrlElicitation(params)
    ) {
      return Promise.resolve(acpUrlElicitationPresentation(params).reply(null))
    }
    if (!lane || context.id === null) {
      throw new AcpRpcError(-32603, 'ACP request arrived with no session to show it')
    }
    const translated = lane.translator.request(method, params, context.id)
    if (translated.settled) {
      if (this.admits()) {
        lane.apply(translated.events)
      }
      return Promise.resolve(translated.settled.reply)
    }
    const presentation =
      translated.presentation && options?.decoratePresentation
        ? options.decoratePresentation(translated.presentation)
        : translated.presentation
    if (presentation && (!this.admits() || context.signal.aborted)) {
      // Reply cancelled without opening a card when nobody can answer.
      return Promise.resolve(presentation.reply(null))
    }
    const openedIndex = translated.events.findIndex((event) => event.type === 'request.open')
    const opened = openedIndex === -1 ? undefined : translated.events[openedIndex]
    if (!presentation || opened?.type !== 'request.open') {
      lane.apply(translated.events)
      throw new AcpRpcError(-32601, `Unsupported ACP client method: ${method}`)
    }
    const key = opened.request
    let dropped = false
    let onDropped = (): void => {
      dropped = true
    }
    const events = translated.events.map((event, index) =>
      index === openedIndex && event.type === 'request.open'
        ? { ...event, body: presentation.body, onDropped: () => onDropped() }
        : event
    )
    lane.apply(events)
    if (dropped) {
      return Promise.resolve(presentation.reply(null))
    }
    return new Promise((resolve) => {
      const entry: OpenRequest = {
        key,
        presentation,
        permission: method === 'session/request_permission',
        signal: context.signal,
        abandonedWithPrompt: lane.translator.abandoningPrompt(method, params),
        onCommitted: options?.onCommitted,
        claimed: false,
        withdrawing: false,
        settle: (reply) => {
          if (this.open.get(key) === entry) {
            this.open.delete(key)
            this.lane()?.agentTurn.awaitRequests(this.open.size > 0)
          }
          resolve(reply)
        }
      }
      this.open.set(key, entry)
      lane.agentTurn.awaitRequests(true)
      onDropped = () => {
        if (this.open.get(key) === entry && !entry.claimed) {
          entry.settle(entry.presentation.reply(null))
        }
      }
      // Unclaimed requests withdraw immediately; claimed answers finish their commit.
      context.signal.addEventListener(
        'abort',
        () => {
          if (this.open.get(key) === entry && !entry.claimed) {
            this.withdraw(entry)
          }
        },
        { once: true }
      )
    })
  }

  async answer(input: {
    itemId: string
    response: AgentSessionPromptResponse
    commit: () => Promise<void>
  }): Promise<void> {
    const entry = this.find(input.itemId)
    if (!entry) {
      throw new AgentSessionPromptUnavailableError(input.itemId)
    }
    let reply: unknown
    try {
      reply = entry.presentation.reply(input.response)
    } catch (error) {
      throw new AgentSessionPromptAnswerRejectedError(errorMessage(error), { cause: error })
    }
    entry.claimed = true
    try {
      await input.commit()
    } catch (error) {
      entry.claimed = false
      if (entry.signal.aborted || entry.withdrawing) {
        this.withdraw(entry)
      }
      throw error
    }
    const expiredPermission = entry.permission && entry.signal.aborted
    if (!expiredPermission && !entry.withdrawing) {
      entry.onCommitted?.(input.response)
      if (entry.presentation.body.kind === 'question') {
        this.onQuestionAnswered?.(entry.presentation.body, input.response)
      }
    }
    entry.settle(reply)
    // Release the timeline's hold; withdrawal keeps the committed answer.
    const lane = this.lane()
    lane?.apply([
      { type: 'request.withdrawn', request: entry.key },
      // A URL request's completion that arrived before the answer was saved applies now.
      ...lane.translator.elicitations.answered(entry.key)
    ])
    if (expiredPermission) {
      // Protocol cancellation already replied while the permission answer was being saved.
      throw new Error(`the agent stopped waiting for the answer to ${input.itemId}`)
    }
  }

  /** Cancel unclaimed requests; let claimed answers finish saving. */
  withdrawAll(cause?: ProviderTimelineWithdrawalCause): void {
    this._withdrawalGeneration += 1
    this.withdrawWhere(() => true, cause)
  }

  /** Cancel requests the agent abandoned when this prompt ended. */
  withdrawPrompt(clientMessageId: string): void {
    this._withdrawalGeneration += 1
    this.withdrawWhere((entry) => entry.abandonedWithPrompt === clientMessageId)
  }

  private withdrawWhere(
    matches: (entry: OpenRequest) => boolean,
    cause?: ProviderTimelineWithdrawalCause
  ): void {
    for (const entry of this.open.values()) {
      if (!matches(entry)) {
        continue
      }
      if (entry.claimed) {
        entry.withdrawing = true
      } else {
        this.withdraw(entry, cause)
      }
    }
  }

  private withdraw(entry: OpenRequest, cause?: ProviderTimelineWithdrawalCause): void {
    entry.settle(entry.presentation.reply(null))
    this.lane()?.apply([
      { type: 'request.withdrawn', request: entry.key, ...(cause ? { cause } : {}) }
    ])
  }

  clear(): void {
    this._withdrawalGeneration += 1
    this.open.clear()
    this.lane()?.agentTurn.awaitRequests(false)
  }

  private find(itemId: string): OpenRequest | null {
    const lane = this.lane()
    if (!lane) {
      return null
    }
    for (const entry of this.open.values()) {
      if (!entry.claimed && lane.isRequestRow(itemId, entry.key)) {
        return entry
      }
    }
    return null
  }
}
