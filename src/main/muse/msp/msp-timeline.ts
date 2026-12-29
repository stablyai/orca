// Translates MSP session notifications into Orca ProviderTimelineEvents.

import type { AgentSessionTurnRetryKind } from '#shared/agent-session/agent-session-turn-activity-wire'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { MspConnection } from './msp-connection'
import type { MuseMspPrompts } from './msp-prompts'
import {
  isMspRecord,
  mspItemSchema,
  mspTurnCompletedSchema,
  parseMspApprovalMode,
  type MspItem,
  type MspTurnCompleted
} from './msp-protocol'
import type { MuseMspSubagents } from './msp-subagents'
import {
  buildMspTurnFailureStatusEvent,
  extractFirstDiffPath,
  translateMspGoalChanged,
  translateMspRootItem,
  translateMspTodoList
} from './msp-timeline-items'

const DIFF_READ_MAX_BYTES = 256 * 1024

export type MuseMspTimelineCallbacks = {
  onTurnStarted?: (turnId: string, at: number) => void
  onTurnEnded?: (turnId: string, terminal: string, at: number) => void
  onCommandAccepted?: (commandId: string, turnId: string | undefined, at: number) => void
  onModelChanged?: (modelId: string) => void
  onEffortChanged?: (effort: string) => void
  onApprovalModeChanged?: (mode: string | undefined) => void
  onNameChanged?: (name: string) => void
  onSkillsChanged?: () => void
  onViewCursor?: (cursor: string) => void
  onViewGap?: (after: string | undefined, next: string | undefined) => void
  onAsyncEvents: (events: ProviderTimelineEvent[]) => void
}

export class MuseMspTimeline {
  private openTurnId: string | null = null
  private readonly endedTurnIds = new Set<string>()
  private lastModelId: string | undefined
  private readonly contextLimits = new Map<string, number>()
  private readonly toolOutputBuffers = new Map<string, string>()
  private readonly fetchedPatches = new Set<string>()
  private readonly commandToClientId = new Map<string, string>()
  private planSnapshotSeq = 0

  constructor(
    private readonly connection: MspConnection,
    private readonly rootSessionId: string,
    private readonly prompts: MuseMspPrompts,
    private readonly subagents: MuseMspSubagents,
    private readonly callbacks: MuseMspTimelineCallbacks
  ) {}

  get activeTurnId(): string | null {
    return this.openTurnId
  }

  noteTurnStarted(turnId: string): void {
    if (this.openTurnId === null && !this.endedTurnIds.has(turnId)) {
      this.openTurnId = turnId
    }
  }

  private recordEndedTurn(turnId: string): void {
    if (this.openTurnId === turnId) {
      this.openTurnId = null
    }
    addBounded(this.endedTurnIds, turnId, 128)
  }

  setContextLimits(limits: ReadonlyMap<string, number>): void {
    this.contextLimits.clear()
    for (const [k, v] of limits) {
      this.contextLimits.set(k, v)
    }
  }

  setActiveModel(modelId: string | undefined): void {
    this.lastModelId = modelId
  }

  registerCommand(commandId: string, clientMessageId: string): void {
    this.commandToClientId.set(commandId, clientMessageId)
  }

  consumeClientMessageId(commandId: string): string | undefined {
    const id = this.commandToClientId.get(commandId)
    this.commandToClientId.delete(commandId)
    return id
  }

  private join(turnId?: string | null): ProviderTimelineJoin {
    const turn = turnId ?? this.openTurnId ?? undefined
    return {
      thread: this.rootSessionId,
      ...(turn ? { turn } : {})
    }
  }

  handleNotification(method: string, params: unknown, at = Date.now()): ProviderTimelineEvent[] {
    const record = isMspRecord(params) ? params : null
    const sessionId = typeof record?.sessionId === 'string' ? record.sessionId : undefined

    // Route subscribed child-session traffic directly to the subagents translator.
    if (sessionId && sessionId !== this.rootSessionId) {
      return this.subagents.isChildSession(sessionId)
        ? this.subagents.handleChildNotification(sessionId, method, params, at)
        : []
    }

    if (typeof record?.viewCursor === 'string') {
      this.callbacks.onViewCursor?.(record.viewCursor)
    }
    if (method === 'view/gap') {
      this.callbacks.onViewGap?.(
        typeof record?.after === 'string' ? record.after : undefined,
        typeof record?.next === 'string' ? record.next : undefined
      )
      return []
    }
    if (method.startsWith('turn/')) {
      return this.handleTurnNotification(method, params, record, at)
    }
    if (method.startsWith('item/')) {
      return this.handleItemNotification(method, record, at)
    }
    if (method.startsWith('approval/') || method.startsWith('userInput/')) {
      return this.handlePromptNotification(method, params, record)
    }
    return this.handleSessionNotification(method, record, at)
  }

  private handleTurnNotification(
    method: string,
    params: unknown,
    record: Record<string, unknown> | null,
    at: number
  ): ProviderTimelineEvent[] {
    const turnId = typeof record?.turnId === 'string' ? record.turnId : undefined
    switch (method) {
      case 'turn/started': {
        if (!turnId) {
          return []
        }
        if (!this.endedTurnIds.has(turnId)) {
          this.openTurnId = turnId
        }
        this.callbacks.onTurnStarted?.(turnId, at)
        const events: ProviderTimelineEvent[] = [{ type: 'turn.open', turn: turnId, at }]
        const commandId = typeof record?.commandId === 'string' ? record.commandId : turnId
        const clientMessageId = this.consumeClientMessageId(commandId)
        if (clientMessageId) {
          events.push({
            type: 'input.accepted',
            clientMessageId,
            requestedAt: at,
            join: this.join(turnId)
          })
          this.callbacks.onCommandAccepted?.(commandId, turnId, at)
        }
        return events
      }
      case 'turn/completed': {
        const parsed = mspTurnCompletedSchema.safeParse(params)
        return parsed.success ? this.handleTurnCompleted(parsed.data, at) : []
      }
      case 'turn/foregroundCompleted':
        return [
          {
            type: 'activity',
            text: 'Waiting on background checks…',
            ...(turnId ? { turn: turnId } : {})
          }
        ]
      case 'turn/modelAttemptStarted':
        return [{ type: 'activity', text: null, ...(turnId ? { turn: turnId } : {}) }]
      case 'turn/modelRetryScheduled':
      case 'turn/retryScheduled':
        return this.handleRetryScheduled(record, at)
      case 'turn/unqueued':
      case 'turn/retracted': {
        if (!turnId || (method === 'turn/retracted' && record?.outcome === 'declined')) {
          return []
        }
        this.recordEndedTurn(turnId)
        this.callbacks.onTurnEnded?.(turnId, 'cancelled', at)
        return [
          { type: 'turn.end', turn: turnId, at, state: 'interrupted', outcome: 'cancellation' }
        ]
      }
      default:
        return []
    }
  }

  private handleItemNotification(
    method: string,
    record: Record<string, unknown> | null,
    at: number
  ): ProviderTimelineEvent[] {
    if (method === 'item/delta') {
      return this.handleItemDelta(record)
    }
    if (method !== 'item/started' && method !== 'item/updated' && method !== 'item/completed') {
      return []
    }
    const parsed = mspItemSchema.safeParse(record?.item)
    if (!parsed.success) {
      return []
    }
    return translateMspRootItem({
      method,
      item: parsed.data,
      at,
      join: this.join(parsed.data.turnId),
      bufferedOutput: this.toolOutputBuffers.get(parsed.data.itemId),
      onToolCompleted: (itemId) => this.toolOutputBuffers.delete(itemId),
      onToolPatch: (item, patchRefId, join) => this.fetchToolDiffAsync(item, patchRefId, join),
      onBackgroundTool: (item, time) => this.subagents.handleBackgroundToolItem(item, time),
      onSubagent: (item, time) => this.subagents.handleSubagentItem(item, time),
      onWorkflow: (item, time) => this.subagents.handleWorkflowItem(item, time),
      onUserMessageCommand: (commandId, turnId, time) => {
        const clientMessageId = this.consumeClientMessageId(commandId)
        if (clientMessageId) {
          this.callbacks.onCommandAccepted?.(commandId, turnId, time)
        }
        return clientMessageId
      }
    })
  }

  private handlePromptNotification(
    method: string,
    params: unknown,
    record: Record<string, unknown> | null
  ): ProviderTimelineEvent[] {
    switch (method) {
      case 'approval/requested':
      case 'approval/updated':
        return this.prompts.receiveApproval(params, this.join())
      case 'approval/reviewing':
        return this.prompts.receiveApprovalReviewing(params)
      case 'approval/resolved': {
        const approvalId = typeof record?.approvalId === 'string' ? record.approvalId : ''
        return approvalId ? this.prompts.receiveApprovalResolved(approvalId) : []
      }
      case 'userInput/requested':
        return this.prompts.receiveUserInput(params, this.join())
      case 'userInput/settled': {
        const userInputId = typeof record?.userInputId === 'string' ? record.userInputId : ''
        return userInputId ? this.prompts.receiveUserInputSettled(userInputId) : []
      }
      default:
        return []
    }
  }

  private handleSessionNotification(
    method: string,
    record: Record<string, unknown> | null,
    at: number
  ): ProviderTimelineEvent[] {
    if (method === 'session/contextUsage') {
      return this.handleContextUsage(record, at)
    }
    if (method === 'session/todoListChanged') {
      // Fresh key per snapshot so settled-tool guards never drop later todo updates or clears.
      const snapshotKey = `${this.openTurnId ?? 'thread'}:${at}:${++this.planSnapshotSeq}`
      return translateMspTodoList(record, snapshotKey, this.join())
    }
    if (method === 'session/goalChanged') {
      return translateMspGoalChanged(record, at, this.join())
    }
    this.handleSessionMetadataNotification(method, record)
    return []
  }

  private handleRetryScheduled(
    record: Record<string, unknown> | null,
    at: number
  ): ProviderTimelineEvent[] {
    const turn = typeof record?.turnId === 'string' ? record.turnId : undefined
    const attempt = typeof record?.attempt === 'number' ? record.attempt : 1
    const maxAttempts = typeof record?.maxAttempts === 'number' ? record.maxAttempts : undefined
    const retryDelayMs = typeof record?.retryDelayMs === 'number' ? record.retryDelayMs : undefined
    const httpStatus = typeof record?.httpStatus === 'number' ? record.httpStatus : undefined
    const rawMessage = typeof record?.message === 'string' ? record.message : undefined
    const kind: AgentSessionTurnRetryKind =
      httpStatus === 429 || record?.errorKind === 'rateLimit'
        ? 'rate_limited'
        : httpStatus !== undefined && httpStatus >= 500
          ? 'server_error'
          : record?.errorKind === 'connection' || record?.errorKind === 'network'
            ? 'connection_error'
            : 'temporary_error'
    const label = maxAttempts
      ? `Retrying model request (${attempt}/${maxAttempts})…`
      : `Retrying model request (attempt ${attempt})…`
    return [
      {
        type: 'activity',
        text: label,
        retry: {
          kind,
          attempt,
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          ...(maxAttempts !== undefined ? { maxAttempts } : {}),
          ...(retryDelayMs !== undefined ? { retryAt: at + retryDelayMs } : {}),
          ...(rawMessage ? { rawMessage } : {})
        },
        ...(turn ? { turn } : {})
      }
    ]
  }

  private handleContextUsage(
    record: Record<string, unknown> | null,
    at: number
  ): ProviderTimelineEvent[] {
    const usedTokens = typeof record?.usedTokens === 'number' ? record.usedTokens : null
    const windowTokens =
      typeof record?.windowTokens === 'number'
        ? record.windowTokens
        : this.lastModelId
          ? this.contextLimits.get(this.lastModelId)
          : undefined
    if (usedTokens === null) {
      return []
    }
    return [
      {
        type: 'context.usage',
        usage: {
          ...(windowTokens !== undefined && windowTokens > 0
            ? { window: { tokens: windowTokens, capturedAt: at } }
            : {}),
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: usedTokens,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 0
            },
            capturedAt: at
          }
        },
        join: this.join()
      }
    ]
  }

  private handleSessionMetadataNotification(
    method: string,
    record: Record<string, unknown> | null
  ): void {
    if (method === 'session/modelChanged') {
      const modelObj = isMspRecord(record?.model) ? record.model : null
      const modelId =
        typeof modelObj?.modelId === 'string'
          ? modelObj.modelId
          : typeof record?.modelId === 'string'
            ? record.modelId
            : undefined
      if (modelId) {
        this.lastModelId = modelId
        this.callbacks.onModelChanged?.(modelId)
      }
      return
    }
    if (method === 'session/reasoningEffortChanged') {
      const effort =
        typeof record?.reasoningEffort === 'string'
          ? record.reasoningEffort
          : typeof record?.effort === 'string'
            ? record.effort
            : undefined
      if (effort) {
        this.callbacks.onEffortChanged?.(effort)
      }
      return
    }
    if (method === 'session/approvalModeChanged') {
      const raw =
        record?.effectiveMode !== undefined && record?.effectiveMode !== null
          ? record.effectiveMode
          : record?.approvalMode !== undefined && record?.approvalMode !== null
            ? record.approvalMode
            : record?.mode
      const mode = parseMspApprovalMode(raw)
      this.callbacks.onApprovalModeChanged?.(mode)
      return
    }
    if (method === 'session/nameChanged') {
      const name =
        typeof record?.name === 'string'
          ? record.name
          : typeof record?.generatedName === 'string'
            ? record.generatedName
            : undefined
      if (name?.trim()) {
        this.callbacks.onNameChanged?.(name.trim())
      }
      return
    }
    if (method === 'skill/changed') {
      this.callbacks.onSkillsChanged?.()
    }
  }

  private handleTurnCompleted(data: MspTurnCompleted, at: number): ProviderTimelineEvent[] {
    const events: ProviderTimelineEvent[] = [{ type: 'activity', text: null, turn: data.turnId }]
    this.recordEndedTurn(data.turnId)
    if (data.terminal === 'failed') {
      events.push(buildMspTurnFailureStatusEvent(data, this.join(data.turnId)))
    }
    events.push({
      type: 'turn.end',
      turn: data.turnId,
      at,
      state: data.terminal === 'cancelled' ? 'interrupted' : 'completed',
      outcome:
        data.terminal === 'completed'
          ? 'success'
          : data.terminal === 'cancelled'
            ? 'cancellation'
            : 'failure',
      ...(data.durationMs !== undefined ? { durationMs: data.durationMs } : {})
    })
    this.callbacks.onTurnEnded?.(data.turnId, data.terminal, at)
    return events
  }

  private handleItemDelta(record: Record<string, unknown> | null): ProviderTimelineEvent[] {
    const itemId = typeof record?.itemId === 'string' ? record.itemId : null
    const field = typeof record?.field === 'string' ? record.field : null
    const delta = typeof record?.delta === 'string' ? record.delta : null
    const turnId = typeof record?.turnId === 'string' ? record.turnId : undefined
    if (!itemId || !field || !delta) {
      return []
    }
    const join = this.join(turnId)
    if (field === 'text') {
      return [
        {
          type: 'text.delta',
          item: { id: `msg:${itemId}` },
          channel: 'assistant',
          text: delta,
          join
        }
      ]
    }
    if (field.startsWith('summary')) {
      return [
        {
          type: 'text.delta',
          item: { id: `reasoning:${itemId}` },
          channel: 'reasoning',
          text: delta,
          join
        }
      ]
    }
    if (field === 'output') {
      const prev = this.toolOutputBuffers.get(itemId) ?? ''
      if (prev.length < DIFF_READ_MAX_BYTES) {
        this.toolOutputBuffers.set(itemId, (prev + delta).slice(0, DIFF_READ_MAX_BYTES))
      }
    }
    return []
  }

  private fetchToolDiffAsync(item: MspItem, patchRefId: string, join: ProviderTimelineJoin): void {
    const key = `${item.itemId}:${patchRefId}`
    if (this.fetchedPatches.has(key) || this.connection.closed) {
      return
    }
    addBounded(this.fetchedPatches, key, 500)
    void this.connection
      .request<{ content?: string }>('item/readOutput', {
        sessionId: this.rootSessionId,
        itemId: item.itemId,
        outputRef: { id: patchRefId },
        offsetBytes: 0,
        lengthBytes: DIFF_READ_MAX_BYTES
      })
      .then((res) => {
        const content = typeof res?.content === 'string' ? res.content : ''
        if (!content.trim()) {
          return
        }
        const files = item.patchSummary?.files ?? 1
        const pathLabel =
          files > 1
            ? `${files} files`
            : (extractFirstDiffPath(content) ?? item.bashTitle ?? item.tool ?? 'Edited file')
        const diffJoin: ProviderTimelineJoin =
          join.turn && this.openTurnId === join.turn
            ? join
            : { thread: this.rootSessionId, scope: AGENT_JOURNAL_THREAD_SCOPE }
        this.callbacks.onAsyncEvents([
          {
            type: 'item.update',
            item: `diff:${item.callId ?? item.itemId}:${patchRefId}`,
            body: { kind: 'diff', path: pathLabel, patch: journalPayload(content) },
            join: diffJoin
          }
        ])
      })
      .catch(() => undefined)
  }
}

function addBounded(set: Set<string>, value: string, max: number): void {
  if (set.size >= max) {
    set.delete(set.values().next().value!)
  }
  set.add(value)
}
