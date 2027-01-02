// Track Hermes state.db subagent snapshots and convert message deltas to ACP child updates.

import type { NativeChatSubagentState } from '#shared/native-chat/native-chat-types'
import type {
  HermesSubagentMessageDelta,
  HermesSubagentSnapshot
} from '../foreign-sqlite-readers/hermes-subagents-result'
import { isRecord } from '#shared/validation/record'

type TrackedChild = {
  id: string
  parentId?: string
  label?: string
  state: NativeChatSubagentState
  tokens: number
  error?: string
  reportedState?: NativeChatSubagentState
  reportedLabel?: string
  reportedTokens?: number
  reportedError?: string
  startedReported: boolean
  hasMoreMessages: boolean
  openToolIds?: Map<string, string>
}

const DELEGATE_TOOL_TITLE = /^delegate_task(?::|\s|$)/u

export const isTerminalHermesChildState = (state: NativeChatSubagentState): boolean =>
  state !== 'working' && state !== 'idle'

export function isDelegateToolTitle(value: unknown): boolean {
  return typeof value === 'string' && DELEGATE_TOOL_TITLE.test(value.trim())
}

export function extractLiveDelegateChildIds(rawOutput: unknown, target: Set<string>): void {
  let parsed: unknown = rawOutput
  if (typeof rawOutput === 'string') {
    try {
      parsed = JSON.parse(rawOutput)
    } catch {
      return
    }
  }
  if (!isRecord(parsed)) {
    return
  }
  const addId = (record: Record<string, unknown>): void => {
    for (const key of ['subagent_id', 'session_id']) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) {
        target.add(value.trim())
      }
    }
  }
  addId(parsed)
  if (Array.isArray(parsed.results)) {
    for (const item of parsed.results) {
      if (isRecord(item)) {
        addId(item)
      }
    }
  }
}

function messageToAcpUpdates(
  child: TrackedChild,
  msg: HermesSubagentMessageDelta
): Record<string, unknown>[] {
  const updates: Record<string, unknown>[] = []
  if (msg.role === 'assistant') {
    const messageId = `hermes-msg-${msg.segmentId}-${msg.id}`
    if (msg.reasoning) {
      updates.push({
        sessionUpdate: 'agent_thought_chunk',
        messageId,
        content: { type: 'text', text: msg.reasoning }
      })
    }
    if (msg.text) {
      updates.push({
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text: msg.text }
      })
    }
    for (const call of msg.toolCalls ?? []) {
      // Compaction can free up a provider ID and copy a retained call to a new
      // SQLite row. The assistant message UID stays the same for that copy.
      const toolCallId = msg.messageUid
        ? `${child.id}:${msg.messageUid}:${call.id}`
        : `${child.id}:${call.id}`
      child.openToolIds ??= new Map()
      child.openToolIds.set(call.id, toolCallId)
      updates.push({
        sessionUpdate: 'tool_call',
        toolCallId,
        title: call.name,
        status: 'in_progress',
        ...(call.input !== undefined ? { rawInput: call.input } : {})
      })
    }
    return updates
  }
  if (msg.role === 'tool') {
    const rawId = msg.toolCallId ?? `hermes-tool-${msg.segmentId}-${msg.id}`
    // Results can arrive on a later poll and parallel calls can finish out of order.
    const toolCallId = child.openToolIds?.get(rawId) ?? `${child.id}:${rawId}`
    child.openToolIds?.delete(rawId)
    updates.push({
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: msg.toolError ? 'failed' : 'completed',
      ...(msg.text !== undefined ? { rawOutput: msg.text } : {})
    })
  }
  return updates
}

export class HermesChildRoster {
  private readonly tracked = new Map<string, TrackedChild>()
  readonly messageCursors: Record<string, number> = {}

  constructor(
    private readonly input: { providerSessionId: string; carriedChildIds?: readonly string[] },
    private readonly enqueue: (payload: Record<string, unknown>) => void
  ) {}

  /** Returns true if any tracked state, metadata, tokens, or messages changed. */
  applySnapshot(snapshot: HermesSubagentSnapshot, seedOnly: boolean, seedPass = false): boolean {
    for (const [segmentId, cursor] of Object.entries(snapshot.nextCursors)) {
      this.messageCursors[segmentId] = Math.max(this.messageCursors[segmentId] ?? 0, cursor)
    }
    const existing = this.tracked.get(snapshot.id)
    if (seedOnly && !existing && isTerminalHermesChildState(snapshot.state)) {
      // Historical subagents from prior turns before reopen: record cursors without re-emitting.
      this.tracked.set(snapshot.id, {
        id: snapshot.id,
        parentId: snapshot.parentId,
        label: snapshot.label,
        state: snapshot.state,
        tokens: snapshot.tokens,
        error: snapshot.error,
        reportedState: snapshot.state,
        reportedLabel: snapshot.label,
        reportedTokens: snapshot.tokens,
        reportedError: snapshot.state === 'failed' ? snapshot.error : undefined,
        startedReported: true,
        hasMoreMessages: false
      })
      for (const id of this.input.carriedChildIds ?? []) {
        if (id === snapshot.id || id === snapshot.subagentId) {
          this.enqueue({
            type: 'status',
            rootSessionId: this.input.providerSessionId,
            childSessionId: id,
            state: snapshot.state,
            ...(snapshot.error ? { error: snapshot.error } : {})
          })
        }
      }
      return false
    }

    if (seedPass && !seedOnly && snapshot.subagentId) {
      // Older Orca builds used this id, and a kept agent may still carry that row as running.
      this.enqueue({
        type: 'status',
        rootSessionId: this.input.providerSessionId,
        childSessionId: snapshot.subagentId,
        state: 'unverifiable'
      })
    }

    const wasTerminal =
      existing !== undefined &&
      existing.reportedState !== undefined &&
      isTerminalHermesChildState(existing.reportedState)
    const restarted = wasTerminal && (snapshot.state === 'working' || snapshot.messages.length > 0)

    const child: TrackedChild = existing ?? {
      id: snapshot.id,
      parentId: snapshot.parentId,
      label: snapshot.label,
      state: snapshot.state,
      tokens: snapshot.tokens,
      error: snapshot.error,
      startedReported: false,
      hasMoreMessages: snapshot.hasMoreMessages
    }
    const prevChanged =
      !existing ||
      child.state !== snapshot.state ||
      child.tokens !== snapshot.tokens ||
      child.error !== snapshot.error ||
      (snapshot.label !== undefined && child.label !== snapshot.label) ||
      snapshot.messages.length > 0

    if (snapshot.parentId) {
      child.parentId = snapshot.parentId
    }
    if (snapshot.label) {
      child.label = snapshot.label
    }
    child.state = snapshot.state
    child.tokens = snapshot.tokens
    child.error = snapshot.error
    child.hasMoreMessages = snapshot.hasMoreMessages
    this.tracked.set(snapshot.id, child)

    const updates = snapshot.messages.flatMap((msg) => messageToAcpUpdates(child, msg))
    const terminal = isTerminalHermesChildState(child.state)

    // Announce working before child frames so AcpChildSessions registers the child with its label.
    if (!child.startedReported || restarted) {
      this.enqueueStatus(child, 'working', restarted)
    }
    for (const update of updates) {
      this.enqueue({
        type: 'update',
        rootSessionId: this.input.providerSessionId,
        childSessionId: child.id,
        ...(child.parentId ? { parentSessionId: child.parentId } : {}),
        ...(child.label ? { label: child.label } : {}),
        update
      })
    }
    // Hold terminal status until all child messages have drained so final replies attach cleanly.
    if (!terminal || !child.hasMoreMessages) {
      this.enqueueStatus(child, undefined, false, restarted)
    }
    return prevChanged
  }

  /** Settle tracked active children whose rows vanished from state.db so polling never pins. */
  reconcileMissing(presentIds: ReadonlySet<string>, activeTruncated = false): boolean {
    if (activeTruncated) {
      return false
    }
    let changed = false
    for (const child of this.tracked.values()) {
      if (
        (isTerminalHermesChildState(child.state) && !child.hasMoreMessages) ||
        presentIds.has(child.id)
      ) {
        continue
      }
      if (!isTerminalHermesChildState(child.state)) {
        child.state = 'unverifiable'
      }
      child.hasMoreMessages = false
      this.enqueueStatus(child)
      changed = true
    }
    return changed
  }

  drainedTerminalIds(): string[] {
    const ids: string[] = []
    for (const child of this.tracked.values()) {
      if (isTerminalHermesChildState(child.state) && !child.hasMoreMessages) {
        ids.push(child.id)
      }
    }
    return ids
  }

  /** Active or still-draining child IDs plus their tracked ancestors so finished parents stay expandable. */
  activeChildIds(): string[] {
    const ids = new Set<string>()
    for (const child of this.tracked.values()) {
      if (isTerminalHermesChildState(child.state) && !child.hasMoreMessages) {
        continue
      }
      let current: TrackedChild | undefined = child
      while (current && !ids.has(current.id)) {
        ids.add(current.id)
        current = current.parentId ? this.tracked.get(current.parentId) : undefined
      }
    }
    return [...ids]
  }

  hasActiveChildren(): boolean {
    for (const child of this.tracked.values()) {
      if (!isTerminalHermesChildState(child.state) || child.hasMoreMessages) {
        return true
      }
    }
    return false
  }

  clear(): void {
    this.tracked.clear()
    for (const key of Object.keys(this.messageCursors)) {
      delete this.messageCursors[key]
    }
  }

  private enqueueStatus(
    child: TrackedChild,
    overrideState?: NativeChatSubagentState,
    forceStarted = false,
    forceEmit = false
  ): void {
    const state = overrideState ?? child.state
    const error = state === 'failed' ? child.error : undefined
    const unchanged =
      child.reportedState === state &&
      child.reportedLabel === child.label &&
      child.reportedError === error &&
      (child.tokens === 0 || child.reportedTokens === child.tokens)
    if (unchanged && !forceStarted && !forceEmit) {
      return
    }
    const isStart = forceStarted || (!child.startedReported && state === 'working')
    child.startedReported ||= isStart
    child.reportedState = state
    child.reportedLabel = child.label
    child.reportedError = error
    child.reportedTokens = child.tokens
    this.enqueue({
      type: 'status',
      rootSessionId: this.input.providerSessionId,
      childSessionId: child.id,
      ...(child.parentId ? { parentSessionId: child.parentId } : {}),
      ...(child.label ? { label: child.label } : {}),
      state,
      ...(isStart ? { started: true } : {}),
      ...(child.tokens > 0 ? { tokens: child.tokens } : {}),
      ...(error ? { error } : {})
    })
  }
}
