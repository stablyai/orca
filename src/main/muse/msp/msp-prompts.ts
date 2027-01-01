// Interactive MSP userInput questions and multi-stage approvals, mapped to Orca timeline prompts.

import { errorMessage } from '#shared/errors/error-message'
import type {
  AgentJournalApprovalItem,
  AgentJournalProducerLinkage,
  AgentJournalPromptOption,
  AgentJournalQuestion,
  AgentJournalQuestionItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers,
  type AgentSessionPromptResponse
} from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin,
  ProviderTimelineWithdrawalCause
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { MspConnection } from './msp-connection'
import {
  PENDING_PROMPT_RESOLUTION,
  approvalOptionIntent,
  buildMspQuestionBody,
  buildMspUserInputAnswers,
  formatApprovalDetail,
  formatApprovalTitle,
  pickDenyChoice
} from './msp-prompt-mapping'
import {
  MSP_ERROR_CODES,
  MspRpcError,
  mspApprovalRequestSchema,
  mspApprovalRequirementRefSchema,
  mspErrorDataRecord,
  mspUserInputRequestSchema,
  type MspApprovalChoice,
  type MspApprovalRequirementRef,
  type MspUserInputQuestion
} from './msp-protocol'

type OpenApproval = {
  kind: 'approval'
  requestKey: string
  approvalId: string
  turnId?: string
  requirementId: MspApprovalRequirementRef
  choices: readonly MspApprovalChoice[]
  subagentId?: string
  claimed: boolean
}

type OpenQuestion = {
  kind: 'question'
  requestKey: string
  userInputId: string
  turnId?: string
  rawQuestions: readonly MspUserInputQuestion[]
  questions: readonly AgentJournalQuestion[]
  body: AgentJournalQuestionItem
  claimed: boolean
}

type OpenPrompt = OpenApproval | OpenQuestion

export class MuseMspPrompts {
  private readonly open = new Map<string, OpenPrompt>()
  private readonly settledApprovals = new Set<string>()
  private readonly settledQuestions = new Set<string>()
  private readonly reviewingApprovals = new Set<string>()

  constructor(
    private readonly connection: MspConnection,
    private readonly lane: JsonlRpcTimelineLane,
    private readonly sessionId: string
  ) {}

  get hasOpen(): boolean {
    return this.open.size > 0
  }

  /** Handle `approval/request` or `approval/requested`. Multi-stage advances open a new request key per sourceIndex. */
  receiveApproval(params: unknown, join: ProviderTimelineJoin): ProviderTimelineEvent[] {
    const parsed = mspApprovalRequestSchema.safeParse(params)
    if (!parsed.success) {
      return []
    }
    const req = parsed.data
    if (this.settledApprovals.has(req.approvalId)) {
      return []
    }
    const events: ProviderTimelineEvent[] = []
    if (this.reviewingApprovals.delete(req.approvalId) && this.reviewingApprovals.size === 0) {
      events.push({ type: 'activity', text: null, ...(req.turnId ? { turn: req.turnId } : {}) })
    }
    const requestKey = `approval:${req.approvalId}:${req.currentRequirementId.sourceIndex}`
    if (this.open.has(requestKey)) {
      return events
    }
    // Withdraw any earlier stage for the same approvalId that was superseded.
    for (const [key, entry] of this.open) {
      if (entry.kind === 'approval' && entry.approvalId === req.approvalId && key !== requestKey) {
        this.open.delete(key)
        if (!entry.claimed) {
          events.push({ type: 'request.withdrawn', request: key })
        }
      }
    }
    const options: AgentJournalPromptOption[] = req.availableChoices.map((choice) => {
      const intent = approvalOptionIntent(choice)
      return {
        id: choice.choiceId,
        label: choice.label,
        ...(choice.rulePreview ? { description: choice.rulePreview } : {}),
        ...(intent ? { intent } : {}),
        ...(intent === 'allow_always' && choice.scope === 'session'
          ? { sessionOnly: true as const }
          : {})
      }
    })
    const declineAcceptsFeedback = req.availableChoices.some(
      (choice) =>
        choice.acceptsFeedback === true &&
        (choice.decision === 'denied' || choice.decision === 'abort')
    )
    const toolName = req.subject?.toolName ?? (req.subject?.kind === 'shell' ? 'shell' : undefined)
    const body: AgentJournalApprovalItem = {
      kind: 'approval',
      title: formatApprovalTitle(req),
      ...(toolName ? { toolName } : {}),
      ...(req.reason ? { decisionReason: req.reason } : {}),
      ...(req.subject?.path ? { blockedPath: req.subject.path } : {}),
      ...(declineAcceptsFeedback ? { declineFeedback: true as const } : {}),
      detail: formatApprovalDetail(req.subject),
      options,
      resolution: PENDING_PROMPT_RESOLUTION
    }
    const turnId = req.turnId ?? join.turn
    const entry: OpenApproval = {
      kind: 'approval',
      requestKey,
      approvalId: req.approvalId,
      ...(turnId ? { turnId } : {}),
      requirementId: req.currentRequirementId,
      choices: req.availableChoices,
      ...(req.subagentOrigin?.subagentId ? { subagentId: req.subagentOrigin.subagentId } : {}),
      claimed: false
    }
    this.open.set(requestKey, entry)
    const producer: AgentJournalProducerLinkage | undefined = req.subagentOrigin?.subagentId
      ? { agentId: req.subagentOrigin.subagentId, producerKind: 'agent' }
      : undefined
    events.push({
      type: 'request.open',
      request: requestKey,
      body,
      outlivesTurn: true,
      ...(producer ? { producer } : {}),
      join: { ...join, ...(req.turnId ? { turn: req.turnId } : {}) }
    })
    return events
  }

  receiveApprovalReviewing(params: unknown): ProviderTimelineEvent[] {
    const parsed = mspApprovalRequestSchema.safeParse(params)
    if (!parsed.success) {
      return []
    }
    const req = parsed.data
    this.reviewingApprovals.add(req.approvalId)
    const label = formatApprovalTitle(req)
    return [
      {
        type: 'activity',
        text: `Reviewing ${label}`,
        ...(req.turnId ? { turn: req.turnId } : {})
      }
    ]
  }

  receiveApprovalResolved(approvalId: string): ProviderTimelineEvent[] {
    if (this.settledApprovals.size >= 1000) {
      const oldest = this.settledApprovals.values().next().value
      if (oldest !== undefined) {
        this.settledApprovals.delete(oldest)
      }
    }
    this.settledApprovals.add(approvalId)
    const events: ProviderTimelineEvent[] = []
    if (this.reviewingApprovals.delete(approvalId) && this.reviewingApprovals.size === 0) {
      events.push({ type: 'activity', text: null })
    }
    for (const [key, entry] of this.open) {
      if (entry.kind === 'approval' && entry.approvalId === approvalId) {
        this.open.delete(key)
        if (!entry.claimed) {
          events.push({ type: 'request.withdrawn', request: key })
        }
      }
    }
    return events
  }

  /** Handle `userInput/request` or `userInput/requested` and disarm auto-resolution timeout. */
  receiveUserInput(params: unknown, join: ProviderTimelineJoin): ProviderTimelineEvent[] {
    const parsed = mspUserInputRequestSchema.safeParse(params)
    if (!parsed.success) {
      return []
    }
    const req = parsed.data
    if (this.settledQuestions.has(req.userInputId)) {
      return []
    }
    const requestKey = `userInput:${req.userInputId}`
    if (this.open.has(requestKey)) {
      return []
    }
    // Disarm Muse's autoResolutionMs countdown immediately so Orca UI/mobile/bot users never get timed out.
    if (req.autoResolutionMs !== undefined) {
      void this.connection
        .notify('userInput/engaged', {
          sessionId: this.sessionId,
          userInputId: req.userInputId
        })
        .catch(() => undefined)
    }
    const { questions, body } = buildMspQuestionBody(req)
    const turnId = req.turnId ?? join.turn
    const entry: OpenQuestion = {
      kind: 'question',
      requestKey,
      userInputId: req.userInputId,
      ...(turnId ? { turnId } : {}),
      rawQuestions: req.questions,
      questions,
      body,
      claimed: false
    }
    this.open.set(requestKey, entry)
    return [
      {
        type: 'request.open',
        request: requestKey,
        body,
        outlivesTurn: true,
        join: { ...join, ...(req.turnId ? { turn: req.turnId } : {}) }
      }
    ]
  }

  receiveUserInputSettled(userInputId: string): ProviderTimelineEvent[] {
    if (this.settledQuestions.size >= 1000) {
      const oldest = this.settledQuestions.values().next().value
      if (oldest !== undefined) {
        this.settledQuestions.delete(oldest)
      }
    }
    this.settledQuestions.add(userInputId)
    const requestKey = `userInput:${userInputId}`
    const entry = this.open.get(requestKey)
    if (!entry) {
      return []
    }
    this.open.delete(requestKey)
    return entry.claimed ? [] : [{ type: 'request.withdrawn', request: requestKey }]
  }

  private findByItemId(itemId: string): OpenPrompt | undefined {
    for (const entry of this.open.values()) {
      if (this.lane.isRequestRow(itemId, entry.requestKey)) {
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
    if (!entry || entry.claimed) {
      throw new AgentSessionPromptUnavailableError(input.itemId)
    }
    if (entry.kind !== input.kind) {
      throw new AgentSessionPromptAnswerRejectedError(
        `Muse prompt kind mismatch: expected ${entry.kind}, got ${input.kind}`
      )
    }

    if (entry.kind === 'approval') {
      const response = input.response
      if (response.kind !== 'option') {
        throw new AgentSessionPromptAnswerRejectedError('Muse approval requires a selected option')
      }
      const choice = entry.choices.find((c) => c.choiceId === response.optionId)
      if (!choice) {
        throw new AgentSessionPromptAnswerRejectedError(
          `Unsupported Muse approval option: ${response.optionId}`
        )
      }
      const feedback =
        choice.acceptsFeedback && response.feedback?.trim() ? response.feedback.trim() : undefined
      entry.claimed = true
      try {
        await input.commit()
      } catch (error) {
        entry.claimed = false
        throw error
      }
      this.open.delete(entry.requestKey)
      await this.submitApprovalDecision(
        entry.approvalId,
        entry.requirementId,
        choice.choiceId,
        feedback
      )
      input.handedOff?.([input.itemId])
      return
    }

    let answers: ReturnType<typeof legacyAgentSessionQuestionAnswers>
    if (input.response.kind === 'answers') {
      answers = input.response.answers
    } else if (input.response.kind === 'option') {
      answers = legacyAgentSessionQuestionAnswers(entry.body, input.response.optionId)
    } else {
      answers = null
    }
    if (!answers || !isValidAgentSessionQuestionAnswers(entry.questions, answers)) {
      throw new AgentSessionPromptAnswerRejectedError(
        'Muse question answer does not match the offered questions'
      )
    }
    let mspAnswers: Record<string, unknown>[]
    try {
      mspAnswers = buildMspUserInputAnswers(entry.rawQuestions, entry.questions, answers)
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
    this.open.delete(entry.requestKey)
    await this.connection.command('userInput/answer', {
      sessionId: this.sessionId,
      userInputId: entry.userInputId,
      answers: mspAnswers
    })
    input.handedOff?.([input.itemId])
  }

  async dismiss(input: {
    itemId: string
    answer: boolean
    commit: () => Promise<void>
  }): Promise<void> {
    const entry = this.findByItemId(input.itemId)
    if (!entry || entry.claimed) {
      await input.commit()
      return
    }
    entry.claimed = true
    try {
      await input.commit()
    } catch (error) {
      entry.claimed = false
      throw error
    }
    this.open.delete(entry.requestKey)
    if (!input.answer) {
      return
    }
    if (entry.kind === 'approval') {
      const deny = pickDenyChoice(entry.choices)
      if (deny) {
        await this.submitApprovalDecision(
          entry.approvalId,
          entry.requirementId,
          deny.choiceId
        ).catch(() => undefined)
      }
      return
    }
    await this.connection
      .command('userInput/cancel', {
        sessionId: this.sessionId,
        userInputId: entry.userInputId,
        reason: 'dismissed'
      })
      .catch(() => undefined)
  }

  /** Withdraw unclaimed prompts belonging to `turnId` after its turn is interrupted. */
  withdrawForTurn(
    turnId: string,
    cause?: ProviderTimelineWithdrawalCause,
    sendWireCancel = false
  ): ProviderTimelineEvent[] {
    return this.withdrawMatching((entry) => entry.turnId === turnId, cause, sendWireCancel)
  }

  /** Withdraw all unclaimed prompts on session close; optionally cancel on the wire. */
  withdrawAll(
    cause?: ProviderTimelineWithdrawalCause,
    sendWireCancel = false
  ): ProviderTimelineEvent[] {
    this.reviewingApprovals.clear()
    return this.withdrawMatching(() => true, cause, sendWireCancel)
  }

  private withdrawMatching(
    matches: (entry: OpenPrompt) => boolean,
    cause?: ProviderTimelineWithdrawalCause,
    sendWireCancel = false
  ): ProviderTimelineEvent[] {
    const events: ProviderTimelineEvent[] = []
    for (const [key, entry] of this.open.entries()) {
      if (!matches(entry)) {
        continue
      }
      this.open.delete(key)
      if (entry.claimed) {
        continue
      }
      events.push({
        type: 'request.withdrawn',
        request: key,
        ...(cause ? { cause } : {})
      })
      if (sendWireCancel && !this.connection.closed) {
        if (entry.kind === 'question') {
          void this.connection
            .command('userInput/cancel', {
              sessionId: this.sessionId,
              userInputId: entry.userInputId,
              reason: 'cancelled'
            })
            .catch(() => undefined)
        } else {
          const deny = pickDenyChoice(entry.choices)
          if (deny) {
            void this.submitApprovalDecision(
              entry.approvalId,
              entry.requirementId,
              deny.choiceId
            ).catch(() => undefined)
          }
        }
      }
    }
    return events
  }

  private async submitApprovalDecision(
    approvalId: string,
    requirementId: MspApprovalRequirementRef,
    choiceId: string,
    feedback?: string
  ): Promise<void> {
    const send = (reqId: MspApprovalRequirementRef) =>
      this.connection.command('approval/decide', {
        sessionId: this.sessionId,
        approvalId,
        requirementId: reqId,
        choiceId,
        ...(feedback ? { feedback } : {})
      })
    try {
      await send(requirementId)
    } catch (error) {
      // Retry once if Muse advanced the stage requirement token while the user was deciding.
      if (error instanceof MspRpcError && error.code === MSP_ERROR_CODES.approvalRequirementStale) {
        const data = mspErrorDataRecord(error)
        const parsedFresh = mspApprovalRequirementRefSchema.safeParse(data?.currentRequirementId)
        if (parsedFresh.success) {
          await send(parsedFresh.data)
          return
        }
      }
      throw error
    }
  }
}
