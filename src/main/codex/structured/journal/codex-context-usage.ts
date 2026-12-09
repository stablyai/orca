import {
  sameAgentSessionContextUsageFacts,
  type AgentSessionContextUsage,
  type AgentSessionTokenUsage
} from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { writeAgentJournalTurnRow } from '../../../native-chat/agent-session-timeline/agent-journal-turn-row-revision'
import { TurnContextUsageThrottle } from '../../../native-chat/agent-session-timeline/turn-context-usage-throttle'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexJournalActiveTurns } from './codex-structured-journal-translation-turn-state'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import { codexTurnLifecycleIdentity } from './codex-structured-journal-translation-turns'

function positiveCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function readCodexTokenUsage(value: unknown): AgentSessionTokenUsage | null {
  const total = readRecord(value)
  const input = tokenCount(total.inputTokens)
  const output = tokenCount(total.outputTokens)
  const cached = tokenCount(total.cachedInputTokens ?? 0)
  if (input === null || output === null || cached === null || cached > input) {
    return null
  }
  return {
    inputTokens: input - cached,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: cached,
    outputTokens: output
  }
}

// last.totalTokens measures context, including after compaction; total is cumulative thread spend.
export function readCodexContextUsage(
  params: unknown,
  capturedAt: number
): AgentSessionContextUsage | null {
  const usage = readRecord(readRecord(params).tokenUsage)
  // Every request reads at least the instructions, so zero is no measurement.
  const usedTokens = positiveCount(readRecord(usage.last).totalTokens)
  const windowTokens = positiveCount(usage.modelContextWindow)
  const totalUsage = readCodexTokenUsage(usage.total)
  if (usedTokens === null && !totalUsage) {
    return null
  }
  if (usedTokens === null || windowTokens === null) {
    // The reading the journal already holds may be measured against another model's window.
    return { used: { kind: 'unknown', capturedAt, ...(totalUsage ? { totalUsage } : {}) } }
  }
  return {
    used: {
      kind: 'report',
      ...(totalUsage ? { totalUsage } : {}),
      // The frame names no model.
      model: 'unknown',
      usedTokens,
      windowTokens,
      percentage: Math.round((usedTokens / windowTokens) * 100),
      categories: [],
      capturedAt
    }
  }
}

type CodexContextUsageRecordInput = {
  activeTurns: Pick<CodexJournalActiveTurns, 'current' | 'has'>
  attributionFor: CodexRowAttribution
  threadId: string
  params: unknown
  capturedAt: number
}

function resolveCodexContextTurnIdentity(
  input: Pick<
    CodexContextUsageRecordInput,
    'activeTurns' | 'attributionFor' | 'threadId' | 'params'
  >
): AgentJournalItemIdentity | null {
  const turnId = readCodexTurnId(input.params) ?? input.activeTurns.current(input.threadId)
  const openTurnId = turnId && input.activeTurns.has(input.threadId, turnId) ? turnId : null
  const scope = openTurnId ? input.attributionFor(input.threadId, openTurnId).turnScope : null
  return scope?.kind === 'turn' ? parseAgentJournalItemKey(scope.turnItemId) : null
}

/** Throttle mid-turn turn-row contextUsage rewrites while keeping live UI updates in memory. */
export class CodexContextUsageTracker {
  private readonly throttle = new TurnContextUsageThrottle<{
    identity: AgentJournalItemIdentity
    contextUsage: AgentSessionContextUsage
  }>((left, right) => sameAgentSessionContextUsageFacts(left.contextUsage, right.contextUsage))
  private readonly latestByTurn = new Map<string, AgentSessionContextUsage>()
  private readonly releaseFlush: (() => void) | undefined
  private livePublished = false

  constructor(private readonly sink: StructuredAgentSessionEventSink) {
    this.releaseFlush = sink.bindLiveText?.({
      read: () => [],
      has: () => this.throttle.hasPending,
      flush: () => this.flushPending(),
      deferrable: true
    })
  }

  record(input: CodexContextUsageRecordInput): void {
    const contextUsage = readCodexContextUsage(input.params, input.capturedAt)
    if (!contextUsage) {
      return
    }
    const identity = resolveCodexContextTurnIdentity(input)
    if (!identity || contextUsage.used?.kind !== 'report') {
      if (identity) {
        const turnKey = agentJournalItemKey(identity)
        this.throttle.forget(turnKey)
        this.rememberTurnUsage(turnKey, contextUsage)
      } else {
        this.throttle.clear()
      }
      writeAgentJournalTurnRow(
        this.sink,
        identity ? { identity } : { newest: true },
        { contextUsage },
        { publish: true }
      )
      this.clearLiveContextUsage()
      return
    }
    const turnKey = agentJournalItemKey(identity)
    const decision = this.throttle.observe({
      turnKey,
      usedTokens: contextUsage.used.usedTokens,
      windowTokens: contextUsage.used.windowTokens,
      at: input.capturedAt,
      payload: { identity, contextUsage }
    })
    this.rememberTurnUsage(turnKey, contextUsage)
    if (decision === 'unchanged') {
      return
    }
    if (decision === 'persist') {
      writeAgentJournalTurnRow(this.sink, { identity }, { contextUsage }, { publish: true })
      this.clearLiveContextUsage()
      return
    }
    this.publishLiveContextUsage(contextUsage)
  }

  recordPrimary(primaryThreadId: string | null, input: CodexContextUsageRecordInput): void {
    if (input.threadId === primaryThreadId) {
      this.record(input)
    }
  }

  settledLifecycle(
    sessionId: string,
    turnId: string,
    settledTurnIds: Set<string>,
    build: () => AgentJournalTurnLifecycle | null
  ): AgentJournalTurnLifecycle | null {
    const lifecycle = build()
    if (!lifecycle) {
      return null
    }
    settledTurnIds.add(turnId)
    return this.withTurnUsage(sessionId, turnId, lifecycle)
  }

  forTurn(sessionId: string, turnId: string): AgentSessionContextUsage | undefined {
    const key = agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
    return this.latestByTurn.get(key) ?? this.throttle.peekPending(key)?.contextUsage
  }

  withTurnUsage(
    sessionId: string,
    turnId: string,
    lifecycle: AgentJournalTurnLifecycle | null
  ): AgentJournalTurnLifecycle | null {
    if (!lifecycle) {
      return null
    }
    const usage = this.forTurn(sessionId, turnId)
    return usage ? { ...lifecycle, contextUsage: usage } : lifecycle
  }

  turnSettledForScope(
    sessionId: string,
    turnId: string,
    turnScope: AgentJournalTurnScope,
    wroteLifecycle: boolean
  ): void {
    const turnItemId =
      turnScope.kind === 'turn'
        ? turnScope.turnItemId
        : agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
    this.turnSettled(turnItemId, wroteLifecycle)
  }

  turnSettled(turnItemId: string, wroteLifecycle: boolean): void {
    const pending = this.throttle.takePending(turnItemId)
    this.latestByTurn.delete(turnItemId)
    if (!wroteLifecycle && pending) {
      writeAgentJournalTurnRow(
        this.sink,
        { identity: pending.identity },
        { contextUsage: pending.contextUsage },
        { publish: true }
      )
    }
    if (!this.throttle.hasPending) {
      this.clearLiveContextUsage()
    }
  }

  sessionSettled(sessionId: string, wroteTurnIds: ReadonlySet<string>): void {
    const writtenKeys = new Set(
      [...wroteTurnIds].map((turnId) =>
        agentJournalItemKey(codexTurnLifecycleIdentity(sessionId, turnId))
      )
    )
    for (const pending of this.throttle.takeAllPending()) {
      if (!writtenKeys.has(agentJournalItemKey(pending.identity))) {
        writeAgentJournalTurnRow(
          this.sink,
          { identity: pending.identity },
          { contextUsage: pending.contextUsage },
          { publish: true }
        )
      }
    }
    this.latestByTurn.clear()
    this.clearLiveContextUsage()
  }

  compacted(): void {
    this.throttle.clear()
    this.latestByTurn.clear()
    this.clearLiveContextUsage()
  }

  flushPending(): void {
    for (const pending of this.throttle.flushAllPending()) {
      writeAgentJournalTurnRow(
        this.sink,
        { identity: pending.identity },
        { contextUsage: pending.contextUsage },
        { publish: true }
      )
    }
    this.clearLiveContextUsage()
  }

  dispose(): void {
    this.flushPending()
    this.releaseFlush?.()
    this.throttle.clear()
    this.latestByTurn.clear()
  }

  private rememberTurnUsage(turnKey: string, contextUsage: AgentSessionContextUsage): void {
    this.latestByTurn.delete(turnKey)
    this.latestByTurn.set(turnKey, contextUsage)
    while (this.latestByTurn.size > 64) {
      const oldest = this.latestByTurn.keys().next()
      if (oldest.done) {
        break
      }
      this.latestByTurn.delete(oldest.value)
    }
  }

  private publishLiveContextUsage(contextUsage: AgentSessionContextUsage): void {
    this.livePublished = true
    this.sink.setContextUsage?.(contextUsage)
  }

  private clearLiveContextUsage(): void {
    if (!this.livePublished) {
      return
    }
    this.livePublished = false
    this.sink.setContextUsage?.(null)
  }
}

/** Resume can replay usage without an open turn; attach it to the newest row then. */
export function recordCodexContextUsage(
  input: CodexContextUsageRecordInput & { sink: StructuredAgentSessionEventSink }
): void {
  const contextUsage = readCodexContextUsage(input.params, input.capturedAt)
  if (!contextUsage) {
    return
  }
  const identity = resolveCodexContextTurnIdentity(input)
  writeAgentJournalTurnRow(
    input.sink,
    identity ? { identity } : { newest: true },
    { contextUsage },
    { publish: true }
  )
}
