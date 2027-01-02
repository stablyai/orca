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
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type {
  AcpChildSessionReport,
  AcpDialect,
  AcpDialectNotification
} from '../acp-dialects/acp-dialect'
import type { SessionNotification } from '../generated/acp-protocol.generated'
import { acpNotificationEnvelopeSchema, readAcpSessionEvent } from '../protocol/acp-session-events'
import { AcpChildActiveCalls } from './acp-child-active-calls'
import { parseAcpSubagentUpdate } from './acp-subagent-update'
import { acpSubagentOutcome, type AcpSubagents } from './acp-subagents'
import type { AcpToolTimeline } from './acp-tool-timeline'
import { acpMessageSnapshot } from './acp-message-snapshot'
import { acpNamedTextKey } from './acp-turn-messages'

const textKey = (item: ProviderTimelineTextItem): string => ('id' in item ? item.id : item.stream)

const sessionSchema = lazyZodSchema(() => z.object({ sessionId: z.string() }))

function scopeAnnouncedChildUpdate(
  childId: string,
  update: SessionNotification['update']
): SessionNotification['update'] {
  if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
    return { ...update, toolCallId: `${childId}:${update.toolCallId}` }
  }
  if (
    (update.sessionUpdate === 'agent_message_chunk' ||
      update.sessionUpdate === 'agent_thought_chunk') &&
    update.messageId
  ) {
    return { ...update, messageId: `${childId}:${update.messageId}` }
  }
  return update
}

export class AcpChildSessions {
  /** ACP has no message end; a child's text closes at the next message on its channel, or when it ends. */
  private readonly openText = new Map<
    string,
    { item: ProviderTimelineTextItem; join: ProviderTimelineJoin }
  >()
  /** Each child's latest text item, until a user message or image; a change starts a new anonymous message. */
  private readonly latestText = new Map<string, string>()
  /** The current run's latest message: its reply if the run completes before more tool work. */
  private readonly replies = new Map<string, { item: string; text: string; final: boolean }>()
  /** Children that have not reported an ending, which a user's Stop also ends. */
  private readonly running = new Set<string>()
  /** The run each live child is executing, so closing its session interrupts it; a rerun gets its own. */
  private readonly executing = new Map<string, symbol>()
  /** Children announced via standard ACP `subagent_update` (RFD #1992), mapped to their parent child id. */
  private readonly acpAnnounced = new Map<string, string | undefined>()
  /** Currently open child tool calls (`childId -> (toolCallId -> toolName)`), so metadata-only hints do not drop input previews. */
  private readonly openChildTools = new Map<string, Map<string, string>>()
  /** Matched native `subagent_update` callKey suppressed for an observer-opened call (`childId -> callKey`). */
  private readonly suppressedNativeToolKeys = new Map<string, string>()
  private readonly activeCalls: AcpChildActiveCalls

  constructor(
    private readonly rootSessionId: string,
    private readonly dialect: AcpDialect,
    private readonly subagents: AcpSubagents,
    private readonly tools: AcpToolTimeline
  ) {
    this.activeCalls = new AcpChildActiveCalls(dialect, subagents, tools)
  }

  live(): readonly string[] {
    return [...this.running]
  }

  executingRun(id: string): symbol | undefined {
    return this.executing.get(id)
  }

  /** Children a kept agent still ran when the earlier app quit: a user's Stop ends them too. */
  carryRunning(ids: readonly string[]): void {
    if (this.dialect.childSessionStop) {
      for (const id of ids) {
        this.running.add(id)
        this.executing.set(id, Symbol(id))
      }
    }
  }

  hasActiveCalls = (): boolean => this.activeCalls.hasActive()

  reconcile(id: string, state: NativeChatSubagentState, at: number): ProviderTimelineEvent[] {
    const events = this.subagents.reconcile(id, state, this.rootSessionId, at)
    if (this.subagents.isEnded(id)) {
      this.openChildTools.delete(id)
      this.suppressedNativeToolKeys.delete(id)
      this.activeCalls.clearChild(id)
    }
    return events
  }

  /** Keeps the latest reply so a late completion can still publish it. A rerun under the same id is
   *  not the run that was stopped, so it stays live. */
  acknowledgeStop(id: string, run: symbol | undefined): ProviderTimelineEvent[] {
    if (this.running.has(id) && this.executing.get(id) !== run) {
      return []
    }
    this.subagents.acknowledgeStop(id)
    return this.settle(id)
  }

  dispose(): void {
    this.openText.clear()
    this.latestText.clear()
    this.replies.clear()
    this.running.clear()
    this.executing.clear()
    this.acpAnnounced.clear()
    this.openChildTools.clear()
    this.suppressedNativeToolKeys.clear()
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
    const subagentUpdate = parseAcpSubagentUpdate(method, params)
    if (subagentUpdate) {
      return this.handleSubagentUpdate(subagentUpdate, loading, turn, at)
    }
    const session = sessionSchema.safeParse(params)
    if (session.success && session.data.sessionId !== this.rootSessionId) {
      return this.handleChildSessionNotification(
        method,
        params,
        session.data.sessionId,
        loading,
        at
      )
    }
    if (extension?.disposition !== 'map' || !extension.child) {
      return undefined
    }
    return extension.replay || loading ? [] : this.report(extension.child, turn, at)
  }

  private handleSubagentUpdate(
    subagentUpdate: NonNullable<ReturnType<typeof parseAcpSubagentUpdate>>,
    loading: boolean,
    turn: string | undefined,
    at: number
  ): ProviderTimelineEvent[] {
    if (loading || subagentUpdate.replay) {
      return []
    }
    const { outerSessionId, childSessionId, label, state, error, tool } = subagentUpdate
    if (childSessionId === this.rootSessionId || childSessionId === outerSessionId) {
      return []
    }
    const parentAgentId =
      outerSessionId === this.rootSessionId
        ? undefined
        : this.subagents.has(outerSessionId)
          ? outerSessionId
          : null
    // Never guess parentage for an unannounced parent session (RFD #1992).
    if (parentAgentId === null) {
      return []
    }
    this.acpAnnounced.set(childSessionId, parentAgentId)
    const restarted = state === 'working' && this.subagents.isEnded(childSessionId)
    if (restarted) {
      this.openChildTools.delete(childSessionId)
      this.suppressedNativeToolKeys.delete(childSessionId)
    }
    const events = this.report(
      {
        rootSessionId: this.rootSessionId,
        agentId: childSessionId,
        ...(parentAgentId ? { parentAgentId } : {}),
        ...(label ? { label } : {}),
        ...(state ? { state } : {}),
        ...(restarted ? { started: true as const } : {}),
        ...(error ? { error } : {})
      },
      turn,
      at
    )
    if (tool && (!state || acpSubagentOutcome(state) === undefined)) {
      if (this.hasOpenChildTool(childSessionId, tool.name)) {
        // Preserve the observer's richer input preview for this invocation only.
        this.openChildTools.delete(childSessionId)
        this.suppressedNativeToolKeys.set(childSessionId, tool.callKey)
      } else if (this.suppressedNativeToolKeys.get(childSessionId) !== tool.callKey) {
        this.openChildTools.delete(childSessionId)
        this.suppressedNativeToolKeys.delete(childSessionId)
        this.subagents.toolCalled(
          childSessionId,
          tool.callKey,
          { name: tool.name, input: undefined },
          at
        )
      }
    }
    return events
  }

  private handleChildSessionNotification(
    method: string,
    params: unknown,
    id: string,
    loading: boolean,
    at: number
  ): ProviderTimelineEvent[] {
    const child = acpNotificationEnvelopeSchema.safeParse(params)
    if (loading || !this.subagents.has(id) || !child.success || child.data._meta?.isReplay) {
      return []
    }
    if (this.acpAnnounced.has(id)) {
      const parsed = readAcpSessionEvent(params)
      if (parsed?.kind === 'known') {
        const parentAgentId = this.acpAnnounced.get(id)
        return this.frame(
          {
            ...parsed.notification,
            sessionId: this.rootSessionId,
            update: scopeAnnouncedChildUpdate(id, parsed.notification.update)
          },
          {
            agentId: id,
            producerKind: 'agent',
            ...(parentAgentId ? { parentAgentId } : {})
          },
          at
        )
      }
    }
    // A child that notifies on its own session supplies only its outcome.
    const state = this.dialect.subagentSessionEnd?.(method, params)
    if (state) {
      this.latestText.delete(id)
      this.openChildTools.delete(id)
      this.suppressedNativeToolKeys.delete(id)
      this.activeCalls.clearChild(id)
    }
    return state ? this.subagents.reconcile(id, state, this.rootSessionId, at) : []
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
      this.openChildTools.delete(child.agentId)
      this.suppressedNativeToolKeys.delete(child.agentId)
    }
    const latest = this.replies.get(child.agentId)
    const reply =
      child.state === 'completed' && latest?.final
        ? sliceAtCodeUnitLimit(latest.text, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH)
        : undefined
    // Plain frames for a known child carry no lifecycle, so they publish no evidence.
    const events =
      child.updateOnly ||
      (known &&
        child.state === undefined &&
        child.tokens === undefined &&
        (child.update !== undefined || child.label === undefined))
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
                ...(child.parentAgentId ? { ownerId: child.parentAgentId } : {}),
                ...(child.state === undefined &&
                !this.running.has(child.agentId) &&
                subagents.isNonStoppable(child.agentId)
                  ? { stoppable: false as const }
                  : {})
              }
            ],
            { thread: rootSessionId, ...(turn === undefined ? {} : { turn }) },
            at
          )
    if (child.update) {
      events.push(
        ...this.frame(
          child.update,
          {
            agentId: child.agentId,
            producerKind: 'agent',
            ...(child.parentAgentId ? { parentAgentId: child.parentAgentId } : {})
          },
          at
        )
      )
    }
    if (child.updateOnly) {
      return events
    }
    if (child.state === undefined || acpSubagentOutcome(child.state) === undefined) {
      this.activeCalls.promote(child.agentId)
      if (child.state !== undefined || !known) {
        this.running.add(child.agentId)
      }
      // A child seen mid-run (its start came before this process) is executing too.
      if (
        (child.started || child.update) &&
        this.running.has(child.agentId) &&
        !this.executing.has(child.agentId)
      ) {
        this.executing.set(child.agentId, Symbol(child.agentId))
      }
    } else {
      this.replies.delete(child.agentId)
      events.push(...this.settle(child.agentId))
    }
    return events
  }

  private settle(id: string): ProviderTimelineEvent[] {
    this.latestText.delete(id)
    this.running.delete(id)
    this.executing.delete(id)
    this.openChildTools.delete(id)
    this.suppressedNativeToolKeys.delete(id)
    this.activeCalls.clearChild(id)
    return [...this.closeText(`${id}:assistant`), ...this.closeText(`${id}:reasoning`)]
  }

  private hasOpenChildTool(childId: string, toolName: string): boolean {
    const open = this.openChildTools.get(childId)
    if (!open) {
      return false
    }
    for (const name of open.values()) {
      if (name === toolName) {
        return true
      }
    }
    return false
  }

  private trackOpenChildTool(
    childId: string,
    callId: string,
    toolName: string | undefined,
    terminal: boolean
  ): void {
    const open = this.openChildTools.get(childId)
    if (terminal) {
      open?.delete(callId)
      if (open && open.size === 0) {
        this.openChildTools.delete(childId)
      }
      return
    }
    if (!toolName) {
      return
    }
    if (open) {
      open.set(callId, toolName)
    } else {
      this.openChildTools.set(childId, new Map([[callId, toolName]]))
    }
  }

  /** Messages and tools only; a child's plans, usage and commands are not the root's. */
  private frame(
    notification: SessionNotification,
    producer: AgentJournalProducerLinkage & { agentId: string },
    at: number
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
        this.latestText.delete(producer.agentId)
        return []
      }
      if (this.dialect.isPlaceholderThought?.(update)) {
        return []
      }
      const channel = update.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'assistant'
      const item = update.messageId
        ? { id: acpNamedTextKey(update.messageId, channel) }
        : { stream: `${producer.agentId}:${update.sessionUpdate}` }
      // OpenCode keeps one fragment per channel open, so only a new message on the same channel ends one.
      const slot = `${producer.agentId}:${channel}`
      const open = this.openText.get(slot)
      const changed =
        open && (open.join.thread !== placed.thread || textKey(open.item) !== textKey(item))
      const snapshot = this.dialect.messageSnapshots && acpMessageSnapshot(update)
      const startsMessage =
        'stream' in item && this.latestText.get(producer.agentId) !== textKey(item)
      events = [
        ...(changed ? this.closeText(slot) : []),
        snapshot || {
          type: 'text.delta',
          item,
          channel,
          text: update.content.text,
          ...(startsMessage ? { startsMessage } : {})
        }
      ]
      if (snapshot && snapshot.complete) {
        this.openText.delete(slot)
      } else if (!open || changed) {
        this.openText.set(slot, { item, join: placed })
      }
      this.latestText.set(producer.agentId, textKey(item))
      if (channel === 'assistant') {
        if (snapshot || startsMessage) {
          this.replies.delete(producer.agentId)
        }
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
      this.activeCalls.observe(producer.agentId, update, toolBody)
      const toolTerminal =
        update.status === 'completed' ||
        update.status === 'failed' ||
        toolBody?.state === 'completed' ||
        toolBody?.state === 'failed'
      this.trackOpenChildTool(producer.agentId, update.toolCallId, toolBody?.name, toolTerminal)
      // Antigravity reports a call once, already completed; it stays the latest until the next.
      if (toolBody && (toolBody.state === 'running' || update.sessionUpdate === 'tool_call')) {
        this.subagents.toolCalled(producer.agentId, update.toolCallId, toolBody, at)
      }
    } else {
      if (update.sessionUpdate === 'user_message_chunk') {
        this.latestText.delete(producer.agentId)
      }
      return []
    }
    return events.map((event) =>
      event.type === 'item.open' ||
      event.type === 'item.update' ||
      event.type === 'item.close' ||
      event.type === 'text.delta' ||
      event.type === 'text.snapshot' ||
      event.type === 'provider.frame'
        ? { ...event, join: placed, producer }
        : event
    )
  }

  private recordReply(agentId: string, item: string, text: string): void {
    const reply = this.replies.get(agentId)
    const prior = reply?.item === item ? reply.text : ''
    // One unit past the cap lets the read see a pair split at the cap and drop it whole.
    this.replies.set(agentId, {
      item,
      text: prior + text.slice(0, AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH + 1 - prior.length),
      final: true
    })
  }

  private closeText(slot: string): ProviderTimelineEvent[] {
    const open = this.openText.get(slot)
    this.openText.delete(slot)
    return open ? [{ type: 'text.close', ...open }] : []
  }
}
