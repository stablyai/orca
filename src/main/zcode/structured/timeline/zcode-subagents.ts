import type {
  AgentChildWorkEvidence,
  AgentChildWorkLiveObservation
} from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type {
  AgentChildWorkOperation,
  AgentChildWorkOutcome
} from '#shared/agent-status/child-work/agent-status-child-work'
import type { AgentJournalProducerLinkage } from '#shared/agent-session/journal/agent-session-journal-types'
import { journalPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'
import type { ZcodeSubagentOrigin } from '../prompts/zcode-structured-interactions'

type TrackedSubagent = {
  childSessionId: string
  agentId?: string
  parentToolCallId?: string
  parentSessionId?: string
  agentType: string
  name: string
  background: boolean
  state: 'working' | 'waiting' | 'ended'
  outcome?: AgentChildWorkOutcome
  lastMessage?: string
  operation?: AgentChildWorkOperation | null
  waitingPrompts: number
  hydratedItemKeys: Set<string>
}

export type ZcodeSubagentObserver = (evidence: AgentChildWorkEvidence) => void

function toolInputPreview(input: unknown): string | undefined {
  if (typeof input === 'string') {
    return input.slice(0, 160)
  }
  const rec = asRecord(input)
  if (!rec) {
    return undefined
  }
  const candidate =
    readString(rec.command) ??
    readString(rec.file_path) ??
    readString(rec.filePath) ??
    readString(rec.path) ??
    readString(rec.pattern) ??
    readString(rec.query) ??
    readString(rec.url) ??
    readString(rec.description)
  return candidate ? candidate.slice(0, 160) : undefined
}

function mapEndedStatus(status: string | undefined): AgentChildWorkOutcome {
  switch (status ?? '') {
    case 'success':
    case 'completed':
      return 'succeeded'
    case 'failed':
    case 'error':
      return 'failed'
    case 'cancelled':
    case 'stopped':
      return 'cancelled'
    default:
      return 'unknown'
  }
}

function projectChildAssistantParts(input: {
  parts: readonly unknown[]
  childSessionId: string
  msgId: string
  rootSessionId: string
  producer: AgentJournalProducerLinkage
  hydratedItemKeys: Set<string>
}): { events: ProviderTimelineEvent[]; lastText: string | null } {
  const { parts, childSessionId, msgId, rootSessionId, producer, hydratedItemKeys } = input
  const events: ProviderTimelineEvent[] = []
  const textChunks: string[] = []
  const reasoningChunks: string[] = []
  for (const rawPart of parts) {
    const part = asRecord(rawPart)
    const type = readString(part?.type)
    if (type === 'text' && typeof part?.text === 'string' && part.text.trim()) {
      textChunks.push(part.text)
    } else if (type === 'reasoning' && typeof part?.text === 'string' && part.text.trim()) {
      reasoningChunks.push(part.text)
    } else if (type === 'tool') {
      const callId = readString(part?.callID) ?? readString(part?.id)
      const state = asRecord(part?.state)
      const status = readString(state?.status)
      if (callId && (status === 'completed' || status === 'error')) {
        const item = `subagent-tool:${childSessionId}:${callId}`
        if (hydratedItemKeys.has(item)) {
          continue
        }
        hydratedItemKeys.add(item)
        const output =
          typeof state?.output === 'string'
            ? state.output
            : typeof state?.error === 'string'
              ? state.error
              : undefined
        events.push({
          type: 'item.close',
          item,
          producer,
          join: { thread: rootSessionId },
          body: {
            kind: 'tool-call',
            name: readString(part?.tool) ?? 'tool',
            input: state?.input ?? {},
            callId,
            state: status === 'error' ? 'failed' : 'completed',
            ...(output !== undefined ? { output: journalPayload(output) } : {})
          }
        })
      }
    }
  }
  if (reasoningChunks.length > 0) {
    const item = `subagent-reasoning:${childSessionId}:${msgId}`
    if (!hydratedItemKeys.has(item)) {
      hydratedItemKeys.add(item)
      events.push({
        type: 'item.close',
        item,
        producer,
        join: { thread: rootSessionId },
        body: {
          kind: 'message',
          role: 'reasoning',
          state: 'completed',
          blocks: [{ type: 'text', text: reasoningChunks.join('\n') }]
        }
      })
    }
  }
  if (textChunks.length === 0) {
    return { events, lastText: null }
  }
  const msgItem = `subagent-msg:${childSessionId}:${msgId}`
  if (hydratedItemKeys.has(msgItem)) {
    return { events, lastText: null }
  }
  hydratedItemKeys.add(msgItem)
  const fullText = textChunks.join('\n')
  events.push({
    type: 'item.close',
    item: msgItem,
    producer,
    join: { thread: rootSessionId },
    body: {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: fullText }]
    }
  })
  return { events, lastText: fullText }
}

export class ZcodeSubagentTracker {
  private readonly children = new Map<string, TrackedSubagent>()
  private readonly byAgentId = new Map<string, string>()
  private readonly byParentToolCallId = new Map<string, string>()

  constructor(
    private readonly rootSessionId: string,
    private readonly emit: ZcodeSubagentObserver
  ) {}

  get activeChildIds(): string[] {
    return [...this.children.values()]
      .filter((child) => child.state !== 'ended')
      .map((child) => child.childSessionId)
  }

  get allChildIds(): string[] {
    return [...this.children.keys()]
  }

  resolveCancelTaskId(handleOrChildId: string): string {
    const child = this.children.get(handleOrChildId)
    return child?.agentId ?? child?.parentToolCallId ?? handleOrChildId
  }

  producerFor(childSessionId: string): AgentJournalProducerLinkage {
    const child = this.children.get(childSessionId)
    const parentAgentId =
      child?.parentSessionId && child.parentSessionId !== this.rootSessionId
        ? child.parentSessionId
        : undefined
    return {
      agentId: childSessionId,
      ...(parentAgentId ? { parentAgentId } : {}),
      ...(child?.parentToolCallId ? { providerParentRef: child.parentToolCallId } : {}),
      producerKind: 'agent'
    }
  }

  private ensureChild(input: {
    childSessionId: string
    agentId?: string
    parentToolCallId?: string
    parentSessionId?: string
    agentType?: string
    name?: string
    background?: boolean
  }): TrackedSubagent {
    let child = this.children.get(input.childSessionId)
    if (!child) {
      child = {
        childSessionId: input.childSessionId,
        agentId: input.agentId,
        parentToolCallId: input.parentToolCallId,
        parentSessionId: input.parentSessionId,
        agentType: input.agentType ?? 'subagent',
        name: input.name ?? 'Subagent',
        background: input.background ?? false,
        state: 'working',
        waitingPrompts: 0,
        hydratedItemKeys: new Set()
      }
      this.children.set(input.childSessionId, child)
    } else {
      if (input.agentId) {
        child.agentId = input.agentId
      }
      if (input.parentToolCallId) {
        child.parentToolCallId = input.parentToolCallId
      }
      if (input.parentSessionId) {
        child.parentSessionId = input.parentSessionId
      }
      if (input.agentType) {
        child.agentType = input.agentType
      }
      if (input.name) {
        child.name = input.name
      }
      if (input.background !== undefined) {
        child.background = input.background
      }
    }
    if (child.agentId) {
      this.byAgentId.set(child.agentId, child.childSessionId)
    }
    if (child.parentToolCallId) {
      this.byParentToolCallId.set(child.parentToolCallId, child.childSessionId)
    }
    return child
  }

  private publishLive(child: TrackedSubagent, observedAt: number, restart?: true): void {
    const observation: AgentChildWorkLiveObservation = {
      handle: {
        idKind: 'thread_id',
        id: child.childSessionId,
        ...(child.parentToolCallId ? { runId: child.parentToolCallId } : {})
      },
      kind: 'agent',
      residency: child.background ? 'background' : 'foreground',
      state: child.waitingPrompts > 0 || child.state === 'waiting' ? 'waiting' : 'working',
      name: child.name,
      description: child.name,
      agentType: child.agentType,
      ...(child.operation !== undefined ? { operation: child.operation } : {}),
      ...(child.lastMessage ? { lastMessage: child.lastMessage } : {}),
      ...(child.parentSessionId && child.parentSessionId !== this.rootSessionId
        ? { ownerId: child.parentSessionId }
        : {}),
      stoppable: true
    }
    this.emit({
      type: 'live',
      observedAt,
      child: observation,
      ...(restart ? { restart } : {})
    })
  }

  observeSubagentToolEvent(
    payload: Record<string, unknown>,
    at: number
  ): AgentJournalProducerLinkage | null {
    if (payload.source !== 'subagent') {
      return null
    }
    const childSessionId =
      readString(payload.childSessionId) ??
      (readString(payload.agentId)
        ? this.byAgentId.get(readString(payload.agentId)!)
        : undefined) ??
      (readString(payload.parentToolCallId)
        ? this.byParentToolCallId.get(readString(payload.parentToolCallId)!)
        : undefined)
    if (!childSessionId) {
      return null
    }
    const wasNew = !this.children.has(childSessionId)
    const child = this.ensureChild({
      childSessionId,
      agentId: readString(payload.agentId),
      parentToolCallId: readString(payload.parentToolCallId),
      agentType: readString(payload.agentType),
      name: readString(payload.description),
      background: payload.background === true
    })

    const kind = readString(payload.kind)
    const toolName = readString(payload.toolName) ?? 'tool'
    const isEnd = kind === 'result' || kind === 'error'
    child.operation = isEnd
      ? null
      : {
          toolName,
          ...(toolInputPreview(payload.input) ? { input: toolInputPreview(payload.input) } : {}),
          basis: 'open',
          observedAt: at
        }

    if (wasNew || child.state === 'ended') {
      const restarted = child.state === 'ended' ? (true as const) : undefined
      child.state = 'working'
      this.publishLive(child, at, restarted)
    } else {
      this.emit({
        type: 'operation',
        observedAt: at,
        childId: child.childSessionId,
        operation: child.operation
      })
    }
    return this.producerFor(childSessionId)
  }

  observeLifecycleEvent(payload: Record<string, unknown>, at: number): void {
    const agentId = readString(payload.agentId)
    const parentToolCallId = readString(payload.parentToolCallId)
    const childSessionId =
      readString(payload.childSessionId) ??
      (agentId ? this.byAgentId.get(agentId) : undefined) ??
      (parentToolCallId ? this.byParentToolCallId.get(parentToolCallId) : undefined)
    if (!childSessionId) {
      return
    }
    const status = readString(payload.status)
    const isStopped =
      status !== undefined || payload.stoppedAt !== undefined || payload.result !== undefined
    const wasKnown = this.children.has(childSessionId)
    const child = this.ensureChild({
      childSessionId,
      agentId,
      parentToolCallId,
      agentType: readString(payload.agentType),
      name: readString(payload.description) ?? readString(payload.prompt),
      background: payload.background === true
    })
    if (isStopped) {
      if (!wasKnown) {
        // Publish live first so Orca records the child's metadata before settling it.
        this.publishLive(child, at)
      }
      this.markEnded(
        child,
        mapEndedStatus(status),
        readString(payload.summaryText) ?? readString(payload.result) ?? readString(payload.error),
        at
      )
    } else {
      const restarted = child.state === 'ended' ? (true as const) : undefined
      child.state = 'working'
      this.publishLive(child, at, restarted)
    }
  }

  observePromptWaiting(origin: ZcodeSubagentOrigin, waiting: boolean, at: number): void {
    const child = this.ensureChild({
      childSessionId: origin.childSessionId,
      agentId: origin.agentId,
      parentToolCallId: origin.parentToolCallId,
      parentSessionId: origin.parentSessionId,
      agentType: origin.agentType,
      name: origin.description
    })
    child.waitingPrompts = Math.max(0, child.waitingPrompts + (waiting ? 1 : -1))
    if (child.state !== 'ended') {
      child.state = child.waitingPrompts > 0 ? 'waiting' : 'working'
      this.publishLive(child, at)
    }
  }

  /** Fold ZCode's `session/subagents` response into Orca's live/settled child-work evidence. */
  hydrateRoster(result: unknown, at: number): string[] {
    const rec = asRecord(result)
    if (!rec) {
      return []
    }
    const touchedIds: string[] = []
    const running = Array.isArray(rec.running) ? rec.running : []
    for (const raw of running) {
      const entry = asRecord(raw)
      const childSessionId = readString(entry?.childSessionId)
      if (!childSessionId) {
        continue
      }
      touchedIds.push(childSessionId)
      const child = this.ensureChild({
        childSessionId,
        agentId: readString(entry?.agentId),
        parentToolCallId: readString(entry?.toolCallId),
        agentType: readString(entry?.subagentType),
        name: readString(entry?.title)
      })
      const status = readString(entry?.status)
      child.state = status === 'waiting' || status === 'blocked' ? 'waiting' : 'working'
      const summary = readString(entry?.summary)
      if (summary) {
        child.lastMessage = summary
      }
      this.publishLive(child, at)
    }

    const ended = asRecord(rec.ended)
    const endedItems = Array.isArray(ended?.items) ? ended.items : []
    for (const raw of endedItems) {
      const entry = asRecord(raw)
      const childSessionId = readString(entry?.childSessionId)
      if (!childSessionId) {
        continue
      }
      touchedIds.push(childSessionId)
      const wasKnown = this.children.has(childSessionId)
      const child = this.ensureChild({
        childSessionId,
        agentId: readString(entry?.agentId),
        parentToolCallId: readString(entry?.toolCallId),
        agentType: readString(entry?.subagentType),
        name: readString(entry?.title)
      })
      if (!wasKnown) {
        // Publish live first so Orca records the child's metadata before settling it.
        this.publishLive(child, at)
      }
      this.markEnded(
        child,
        mapEndedStatus(readString(entry?.status)),
        readString(entry?.summary),
        at
      )
    }
    return touchedIds
  }

  /** Project persisted child messages (`session/messages`) into journal events for drill-down. */
  projectChildMessages(childSessionId: string, messagesResult: unknown): ProviderTimelineEvent[] {
    const child = this.children.get(childSessionId)
    if (!child) {
      return []
    }
    const producer = this.producerFor(childSessionId)
    const rec = asRecord(messagesResult)
    const list = Array.isArray(rec?.messages)
      ? rec.messages
      : Array.isArray(messagesResult)
        ? messagesResult
        : []
    const events: ProviderTimelineEvent[] = []

    for (const rawMsg of list) {
      const msg = asRecord(rawMsg)
      const info = asRecord(msg?.info) ?? msg
      const role = readString(info?.role)
      const msgId = readString(info?.messageId) ?? readString(info?.id)
      if (!msgId || role !== 'assistant') {
        continue
      }
      const parts = Array.isArray(msg?.parts) ? msg.parts : []
      const projected = projectChildAssistantParts({
        parts,
        childSessionId,
        msgId,
        rootSessionId: this.rootSessionId,
        producer,
        hydratedItemKeys: child.hydratedItemKeys
      })
      events.push(...projected.events)
      if (projected.lastText) {
        child.lastMessage = projected.lastText.slice(0, 500)
      }
    }
    return events
  }

  noteTurnStarted(at: number, newConversation?: true): void {
    this.emit({
      type: 'turn-started',
      observedAt: at,
      ...(newConversation ? { newConversation } : {})
    })
  }

  noteSessionEnded(at: number): void {
    this.emit({ type: 'session-ended', observedAt: at })
  }

  private markEnded(
    child: TrackedSubagent,
    outcome: AgentChildWorkOutcome,
    lastMessage: string | undefined,
    at: number
  ): void {
    if (child.state === 'ended' && child.outcome === outcome) {
      return
    }
    child.state = 'ended'
    child.outcome = outcome
    child.operation = null
    if (lastMessage) {
      child.lastMessage = lastMessage.slice(0, 500)
    }
    this.emit({
      type: 'ended',
      observedAt: at,
      handle: {
        idKind: 'thread_id',
        id: child.childSessionId,
        ...(child.parentToolCallId ? { runId: child.parentToolCallId } : {})
      },
      outcome,
      ...(child.lastMessage ? { lastMessage: child.lastMessage } : {})
    })
  }
}
