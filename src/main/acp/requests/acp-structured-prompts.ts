// Claim requests through journal commit before replying so competing clients cannot answer twice.

import type { AgentSessionPromptResponse } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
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
  claimed: boolean
  /** Deferred withdrawal applies if the claimed answer fails to save. */
  withdrawing: boolean
  settle: (reply: unknown) => void
}

export class AcpStructuredPrompts {
  private readonly open = new Map<string, OpenRequest>()
  private pendingChecks = 0
  private onSettled: (() => void) | null = null
  private _withdrawalGeneration = 0

  constructor(
    private readonly lane: () => AcpStructuredLane | null,
    /** Allows interactive requests and content from requests that settled immediately. */
    private readonly admits: () => boolean
  ) {}

  get size(): number {
    return this.open.size
  }

  get hasPendingRequests(): boolean {
    return this.open.size > 0 || this.pendingChecks > 0
  }

  setOnSettled(listener: (() => void) | null): void {
    this.onSettled = listener
  }

  /** Tracks an async permission check running before a request opens a card or replies directly. */
  beginPending(): () => void {
    this.pendingChecks += 1
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      this.pendingChecks -= 1
      if (!this.hasPendingRequests) {
        this.onSettled?.()
      }
    }
  }

  /** Advances on every Stop, prompt-end withdrawal, or clear so pre-await requests cannot outlive it. */
  get withdrawalGeneration(): number {
    return this._withdrawalGeneration
  }

  handle(method: string, params: unknown, context: AcpRequestContext): Promise<unknown> {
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
    if (translated.presentation && (!this.admits() || context.signal.aborted)) {
      // Reply cancelled without opening a card when nobody can answer.
      return Promise.resolve(translated.presentation.reply(null))
    }
    const openedIndex = translated.events.findIndex((event) => event.type === 'request.open')
    const opened = openedIndex === -1 ? undefined : translated.events[openedIndex]
    if (!translated.presentation || opened?.type !== 'request.open') {
      lane.apply(translated.events)
      throw new AcpRpcError(-32601, `Unsupported ACP client method: ${method}`)
    }
    const key = opened.request
    const presentation = translated.presentation
    let dropped = false
    let onDropped = (): void => {
      dropped = true
    }
    const events = translated.events.map((event, index) =>
      index === openedIndex && event.type === 'request.open'
        ? { ...event, onDropped: () => onDropped() }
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
        claimed: false,
        withdrawing: false,
        settle: (reply) => {
          let settled = false
          if (this.open.get(key) === entry) {
            this.open.delete(key)
            this.lane()?.agentTurn.awaitRequests(this.open.size > 0)
            settled = !this.hasPendingRequests
          }
          resolve(reply)
          if (settled) {
            this.onSettled?.()
          }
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
      throw new AgentSessionPromptAnswerRejectedError(
        error instanceof Error ? error.message : String(error)
      )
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
    entry.settle(reply)
    // Release the timeline's hold; withdrawal keeps the committed answer.
    const lane = this.lane()
    lane?.apply([
      { type: 'request.withdrawn', request: entry.key },
      // A URL request's completion that arrived before the answer was saved applies now.
      ...lane.translator.elicitations.answered(entry.key)
    ])
    if (entry.permission && entry.signal.aborted) {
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
    const hadOpen = this.open.size > 0
    this._withdrawalGeneration += 1
    this.open.clear()
    this.lane()?.agentTurn.awaitRequests(false)
    if (hadOpen && !this.hasPendingRequests) {
      this.onSettled?.()
    }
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
