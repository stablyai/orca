// Subagents that report as child sessions of the root; their rows never open, end or join root turns.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalProducerLinkage
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin,
  ProviderTimelineTextItem
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { z } from 'zod'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AcpChildSessionReport,
  AcpDialect,
  AcpDialectNotification
} from '../acp-dialects/acp-dialect'
import type { SessionNotification, ToolCallUpdate } from '../generated/acp-protocol.generated'
import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
import { acpSubagentOutcome, type AcpSubagents } from './acp-subagents'
import type { AcpToolTimeline } from './acp-tool-timeline'
import { acpNamedTextKey } from './acp-turn-messages'

const textKey = (item: ProviderTimelineTextItem): string => ('id' in item ? item.id : item.stream)

const sessionSchema = lazyZodSchema(() => z.object({ sessionId: z.string() }))

export class AcpChildSessions {
  /** ACP has no message end; a child's text closes at the next message on its channel, or when it ends. */
  private readonly openText = new Map<string, ProviderTimelineTextItem>()
  /** The current run's latest message: its reply if the run completes before more tool work. */
  private readonly replies = new Map<string, { item: string; text: string; final: boolean }>()
  /** Children that have not reported an ending, which a user's Stop also ends. */
  private readonly running = new Set<string>()
  /** Live children whose execution has started, so closing their session interrupts it. */
  private readonly executing = new Set<string>()
  /** Backgroundable running calls attributed to each child (bounded to protect against orphans). */
  private readonly activeCalls = new BoundedMap<string, Set<string>>({ maxEntries: 128 })

  constructor(
    private readonly rootSessionId: string,
    private readonly dialect: AcpDialect,
    private readonly subagents: AcpSubagents,
    private readonly tools: AcpToolTimeline
  ) {}

  live(): readonly string[] {
    return [...this.running]
  }

  started(id: string): boolean {
    return this.executing.has(id)
  }

  /** Children a kept agent still ran when the earlier app quit: a user's Stop ends them too. */
  carryRunning(ids: readonly string[]): void {
    if (this.dialect.childSessionStop) {
      for (const id of ids) {
        this.running.add(id)
        this.executing.add(id)
      }
    }
  }

  hasActiveCalls(): boolean {
    for (const [agentId, calls] of this.activeCalls.entries()) {
      if (calls.size === 0 || this.subagents.isEnded(agentId)) {
        this.activeCalls.delete(agentId)
        continue
      }
      if (this.subagents.has(agentId)) {
        return true
      }
    }
    return false
  }

  reconcile(id: string, state: NativeChatSubagentState, at: number): ProviderTimelineEvent[] {
    const events = this.subagents.reconcile(id, state, this.rootSessionId, at)
    if (this.subagents.isEnded(id)) {
      this.activeCalls.delete(id)
    }
    return events
  }

  dispose(): void {
    this.openText.clear()
    this.replies.clear()
    this.running.clear()
    this.executing.clear()
    this.activeCalls.clear()
  }

  /** A child session's events, or undefined when the notification is the root's own. */
  notification(
    method: string,
    params: unknown,
    extension: AcpDialectNotification | undefined,
    loading: boolean,
    /** The open root turn, where a newly seen subagent is announced. */
    turn: string | undefined,
    at: number
  ): ProviderTimelineEvent[] | undefined {
    const session = sessionSchema.safeParse(params)
    if (session.success && session.data.sessionId !== this.rootSessionId) {
      // A child that notifies on its own session supplies only its outcome.
      const id = session.data.sessionId
      const child = acpNotificationEnvelopeSchema.safeParse(params)
      if (loading || !this.subagents.has(id) || !child.success || child.data._meta?.isReplay) {
        return []
      }
      const state = this.dialect.subagentSessionEnd?.(method, params)
      if (state) {
        this.activeCalls.delete(id)
      }
      return state ? this.subagents.reconcile(id, state, this.rootSessionId, at) : []
    }
    if (extension?.disposition !== 'map' || !extension.child) {
      return undefined
    }
    return extension.replay || loading ? [] : this.report(extension.child, turn, at)
  }

  private report(
    child: AcpChildSessionReport,
    turn: string | undefined,
    at: number
  ): ProviderTimelineEvent[] {
    const { rootSessionId, subagents } = this
    if (child.rootSessionId !== rootSessionId) {
      return []
    }
    const known = subagents.has(child.agentId)
    if (child.started) {
      this.replies.delete(child.agentId)
    }
    const latest = this.replies.get(child.agentId)
    const reply = child.state === 'completed' && latest?.final ? latest.text : undefined
    // Plain frames for a known child carry no lifecycle, so they publish no evidence.
    const events =
      child.updateOnly || (known && child.state === undefined && child.tokens === undefined)
        ? []
        : subagents.translate(
            [
              {
                id: child.agentId,
                ...(child.state !== undefined
                  ? { state: child.state }
                  : known
                    ? {}
                    : { state: 'working' }),
                ...(child.label ? { label: child.label } : {}),
                ...(child.tokens !== undefined ? { tokens: child.tokens } : {}),
                ...(child.started ? { restart: true as const } : {}),
                ...(child.error ? { error: child.error } : {}),
                ...(reply ? { reply } : {}),
                ...(child.parentAgentId ? { ownerId: child.parentAgentId } : {})
              }
            ],
            { thread: rootSessionId, ...(turn === undefined ? {} : { turn }) },
            at
          )
    if (child.update) {
      events.push(
        ...this.frame(child.update, {
          agentId: child.agentId,
          producerKind: 'agent',
          ...(child.parentAgentId ? { parentAgentId: child.parentAgentId } : {})
        })
      )
    }
    if (child.updateOnly) {
      return events
    }
    if (child.state === undefined || acpSubagentOutcome(child.state) === undefined) {
      if (child.state !== undefined || !known) {
        this.running.add(child.agentId)
      }
      // A child seen mid-run (its start came before this process) is executing too.
      if ((child.started || child.update) && this.running.has(child.agentId)) {
        this.executing.add(child.agentId)
      }
    } else {
      this.running.delete(child.agentId)
      this.executing.delete(child.agentId)
      this.replies.delete(child.agentId)
      this.activeCalls.delete(child.agentId)
      events.push(
        ...this.closeText(`${child.agentId}:assistant`),
        ...this.closeText(`${child.agentId}:reasoning`)
      )
    }
    return events
  }

  /** Messages and tools only; a child's plans, usage and commands are not the root's. */
  private frame(
    notification: SessionNotification,
    producer: AgentJournalProducerLinkage & { agentId: string }
  ): ProviderTimelineEvent[] {
    const join = { thread: notification.sessionId }
    // Thread scope keeps child rows writable after the turn that spawned them settles.
    const placed: ProviderTimelineJoin = { ...join, scope: AGENT_JOURNAL_THREAD_SCOPE }
    const update = notification.update
    let events: ProviderTimelineEvent[]
    if (
      update.sessionUpdate === 'agent_message_chunk' ||
      update.sessionUpdate === 'agent_thought_chunk'
    ) {
      if (update.content.type !== 'text') {
        return []
      }
      const channel = update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'assistant'
      const item = update.messageId
        ? { id: acpNamedTextKey(update.messageId, channel) }
        : { stream: `${producer.agentId}:${update.sessionUpdate}` }
      // OpenCode keeps one fragment per channel open, so only a new message on the same channel ends one.
      const slot = `${producer.agentId}:${channel}`
      const open = this.openText.get(slot)
      events = [
        ...(open === undefined || textKey(open) === textKey(item) ? [] : this.closeText(slot)),
        { type: 'text.delta', item, channel, text: update.content.text }
      ]
      this.openText.set(slot, item)
      if (channel === 'assistant') {
        this.recordReply(producer.agentId, textKey(item), update.content.text)
      }
    } else if (
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'tool_call_update'
    ) {
      const latest = this.replies.get(producer.agentId)
      if (update.sessionUpdate === 'tool_call' && latest) {
        // Commentary unless the same message continues; its row keeps the text from before the tool.
        latest.final = false
      }
      // An unscoped join keeps partial tool context between updates.
      events = this.tools.translate(update, this.dialect, join)
      const first = events[0]
      const toolBody =
        first &&
        (first.type === 'item.open' ||
          first.type === 'item.update' ||
          first.type === 'item.close') &&
        first.body.kind === 'tool-call'
          ? first.body
          : undefined
      this.trackChildCall(producer.agentId, update, toolBody)
    } else {
      return []
    }
    return events.map((event) =>
      event.type === 'item.open' ||
      event.type === 'item.update' ||
      event.type === 'item.close' ||
      event.type === 'text.delta' ||
      event.type === 'provider.frame'
        ? { ...event, join: placed, producer }
        : event
    )
  }

  private recordReply(agentId: string, item: string, text: string): void {
    const reply = this.replies.get(agentId)
    const prior = reply?.item === item ? reply.text : ''
    // The record keeps a bounded preview, so only its prefix is worth holding.
    this.replies.set(agentId, {
      item,
      text: prior + text.slice(0, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH - prior.length),
      final: true
    })
  }

  private trackChildCall(
    agentId: string,
    update: ToolCallUpdate,
    toolBody: AgentJournalToolCallItem | undefined
  ): void {
    const terminal =
      update.status === 'completed' ||
      update.status === 'failed' ||
      toolBody?.state === 'completed' ||
      toolBody?.state === 'failed'
    if (terminal) {
      const calls = this.activeCalls.get(agentId)
      if (calls) {
        calls.delete(update.toolCallId)
        if (calls.size === 0) {
          this.activeCalls.delete(agentId)
        }
      }
      return
    }
    const state = this.tools.callState(update.toolCallId)
    if (
      !this.dialect.reactiveWakeups ||
      update.status === 'pending' ||
      state?.pending === true ||
      this.subagents.isEnded(agentId)
    ) {
      return
    }
    const name = toolBody?.name ?? update.name ?? ''
    if (
      update.kind !== 'execute' &&
      state?.execute !== true &&
      !this.dialect.canOutliveFailedTurn?.({ name })
    ) {
      return
    }
    let calls = this.activeCalls.get(agentId)
    if (!calls) {
      calls = new Set()
      this.activeCalls.set(agentId, calls)
    }
    calls.add(update.toolCallId)
  }

  private closeText(slot: string): ProviderTimelineEvent[] {
    const item = this.openText.get(slot)
    this.openText.delete(slot)
    const join = { thread: this.rootSessionId, scope: AGENT_JOURNAL_THREAD_SCOPE }
    return item ? [{ type: 'text.close', item, join }] : []
  }
}
