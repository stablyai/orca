import type { StructuredAgentSessionEndedEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type {
  AgentChildWorkEvidence,
  AgentChildWorkLiveObservation
} from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { CodexBackgroundCommandChange } from './codex-background-command-tracker'
import type {
  CodexBackgroundTaskEvent,
  CodexBackgroundTaskFrame
} from './codex-background-task-frames'
import {
  codexChildMessageText,
  codexChildToolCall,
  codexChildTurnOutcome,
  codexToolCallEnded,
  type CodexChildToolCall
} from './codex-child-work-translation'
import { readRecord } from '../../app-server/codex-item-field-readers'
import '../items/codex-structured-item-translation'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import {
  codexThreadWaitsOnUser,
  readCodexTurnId
} from '../../app-server/codex-structured-thread-facts'
import { CODEX_TOKEN_USAGE_METHOD, readCodexThreadTokenTotal } from './codex-subagent-activity'
import { CodexSubagentEffortChecks } from './codex-subagent-effort'
import type { CodexExecutionChild, CodexSubagentExecutions } from './codex-subagent-executions'
import { markLiveEvidenceOccurrence } from '../../../native-chat/agent-session-wire/command-details/structured-command-occurrence'

const CHILD_FRAME_METHODS: ReadonlySet<string> = new Set([
  'item/started',
  'item/completed',
  'thread/status/changed',
  CODEX_TOKEN_USAGE_METHOD
])

/** openedAt retains the host time of the first drain carrying this call. */
type OpenCall = CodexChildToolCall & { turnId: string | null; openedAt?: number }

type ChildFacts = {
  openCalls: Map<string, OpenCall>
  lastMessage?: { turnId: string | null; text: string }
  totalTokens?: number
  waiting: boolean
  liveSeen?: boolean
  /** The last observation handed to the host, so an unchanged re-derivation sends nothing. */
  published?: string
}

export type CodexPendingChildWork = (observedAt: number) => AgentChildWorkEvidence

function ofTurn<T extends { turnId: string | null }>(fact: T | undefined, turnId: string) {
  return fact?.turnId === turnId ? fact : undefined
}

function commandLive(
  command: Extract<CodexBackgroundCommandChange, { type: 'started' }>,
  ownerId: string | null,
  stopsTerminals: boolean
) {
  // Capture lifecycle fields and the weak occurrence marker only, never the command's text.
  const { task, backgrounded, processId, occurrence } = command
  return (observedAt: number): AgentChildWorkEvidence => {
    const child: AgentChildWorkLiveObservation = {
      handle: { idKind: 'task_id', id: task.id },
      kind: 'command',
      residency: backgrounded ? 'background' : 'foreground',
      state: 'working',
      ...(task.description ? { description: task.description } : {}),
      ...(ownerId !== null ? { ownerId } : {}),
      stoppable: stopsTerminals && backgrounded && processId !== undefined
    }
    if (occurrence) {
      markLiveEvidenceOccurrence(child, occurrence)
    }
    return { type: 'live', observedAt, child }
  }
}

export class CodexChildWorkEvidence {
  readonly effortChecks = new CodexSubagentEffortChecks()
  private readonly facts = new Map<string, ChildFacts>()
  private pending: CodexPendingChildWork[] = []

  constructor(
    private readonly primaryThreadId: string,
    private readonly executions: CodexSubagentExecutions,
    private readonly liveCommands: (threadId: string) => readonly CodexBackgroundCommandChange[],
    private readonly stopsTerminals: () => boolean = () => false
  ) {}

  restateCommands(commands: readonly CodexBackgroundCommandChange[]): void {
    this.queueCommands(commands)
  }

  restateChild(threadId: string): void {
    if (threadId !== this.primaryThreadId) {
      this.queueChild(threadId)
    }
  }

  /** Call after the tracker applies the frame; observations use its updated execution state. */
  observe(
    event: CodexBackgroundTaskEvent,
    frame: CodexBackgroundTaskFrame | null,
    commands: readonly CodexBackgroundCommandChange[]
  ): void {
    this.queueCommands(commands)
    for (const threadId of this.childThreads(event, frame)) {
      const facts = this.factsFor(threadId)
      if (event.threadId === threadId) {
        this.record(facts, event)
      }
      this.queueChild(threadId)
    }
  }

  clear(
    commands: readonly CodexBackgroundCommandChange[],
    processExit?: StructuredAgentSessionEndedEvent['processExit']
  ): void {
    if (processExit?.root === 'exited' && processExit.workload === 'exited') {
      for (const child of this.executions.workingChildren()) {
        const { agentThreadId, execution } = child
        if (execution) {
          this.pending.push((observedAt) => ({
            type: 'ended',
            observedAt,
            handle: { idKind: 'thread_id', id: agentThreadId, runId: execution.turnId },
            outcome: 'cancelled'
          }))
        }
      }
    }
    this.facts.clear()
    this.effortChecks.clear()
    this.queueCommands(commands)
    this.pending.push((observedAt) => ({ type: 'session-ended', observedAt }))
  }

  drain(observedAt: number): AgentChildWorkEvidence[] {
    const pending = this.pending
    this.pending = []
    return pending.map((edge) => edge(observedAt))
  }

  private childThreads(
    event: CodexBackgroundTaskEvent,
    frame: CodexBackgroundTaskFrame | null
  ): string[] {
    const threadIds =
      frame?.kind === 'subagents'
        ? frame.children.map((child) => child.agentThreadId)
        : frame || CHILD_FRAME_METHODS.has(event.method)
          ? [event.threadId]
          : []
    return threadIds.filter((threadId) => threadId !== this.primaryThreadId)
  }

  // Primary-thread commands have no child owner; ended commands leave no record.
  private queueCommands(commands: readonly CodexBackgroundCommandChange[]): void {
    for (const command of commands) {
      if (command.type === 'started') {
        const ownerId = command.threadId === this.primaryThreadId ? null : command.threadId
        this.pending.push(commandLive(command, ownerId, this.stopsTerminals()))
        continue
      }
      const { taskId } = command
      this.pending.push((observedAt) => ({
        type: 'removed',
        observedAt,
        handle: { idKind: 'task_id', id: taskId }
      }))
    }
  }

  private record(facts: ChildFacts, event: CodexBackgroundTaskEvent): void {
    if (event.method === CODEX_TOKEN_USAGE_METHOD) {
      facts.totalTokens = readCodexThreadTokenTotal(event.params)?.totalTokens ?? facts.totalTokens
      return
    }
    if (event.method === 'thread/status/changed') {
      facts.waiting = codexThreadWaitsOnUser(event.params)
      return
    }
    const item = readCodexThreadItem(readRecord(event.params).item)
    if (!item) {
      return
    }
    // A frame that names no turn belongs to the one the child is running.
    const turnId =
      readCodexTurnId(event.params) ??
      this.executions.find(event.threadId)?.execution?.turnId ??
      null
    const text = event.method === 'item/completed' ? codexChildMessageText(item) : undefined
    if (text) {
      facts.lastMessage = { turnId, text }
    }
    // Closing frames need not restate the call's input.
    if (codexToolCallEnded(event.method, item)) {
      facts.openCalls.delete(item.id)
      return
    }
    const call = codexChildToolCall(item)
    if (call && !facts.openCalls.has(item.id)) {
      facts.openCalls.set(item.id, { ...call, turnId })
    }
  }

  // Only announced children with a turn can receive records.
  private queueChild(threadId: string): void {
    const child = this.executions.find(threadId)
    const facts = this.facts.get(threadId)
    if (!child?.registered || !child.execution || !facts) {
      return
    }
    const { turnId, state } = child.execution
    if (state === 'working') {
      facts.liveSeen = true
    }
    if (facts.liveSeen && child.effort === null && child.unresolvedEffort !== null) {
      this.effortChecks.noteWorking(threadId)
    }
    if (state !== 'working') {
      facts.openCalls.clear()
      facts.waiting = false
      const lastMessage = ofTurn(facts.lastMessage, turnId)?.text
      const { totalTokens } = facts
      const effort = child.effort ?? undefined
      const outcome = codexChildTurnOutcome(state)
      const published = this.publish(
        facts,
        JSON.stringify(['ended', turnId, state, effort ?? null]),
        (observedAt) => ({
          type: 'ended',
          observedAt,
          handle: { idKind: 'thread_id', id: threadId, runId: turnId },
          outcome,
          ...(effort !== undefined ? { effort } : {}),
          ...(lastMessage ? { lastMessage } : {}),
          ...(totalTokens !== undefined ? { totalTokens } : {})
        })
      )
      if (facts.lastMessage?.turnId === turnId && (published || state !== 'unverifiable')) {
        facts.lastMessage = undefined
      }
      return
    }
    for (const [itemId, call] of facts.openCalls) {
      if (!ofTurn(call, turnId)) {
        facts.openCalls.delete(itemId)
      }
    }
    const observation = this.liveAgent(threadId, child, facts, turnId)
    const openCall = [...facts.openCalls].at(-1)
    const announced = facts.published !== undefined
    this.publish(facts, JSON.stringify(['live', observation, openCall?.[0]]), (observedAt) => {
      if (!openCall) {
        return { type: 'live', observedAt, child: { ...observation, operation: null } }
      }
      const [, call] = openCall
      call.openedAt ??= observedAt
      const operation = {
        toolName: call.toolName,
        ...(call.input ? { input: call.input } : {}),
        basis: 'open' as const,
        observedAt: call.openedAt
      }
      return { type: 'live', observedAt, child: { ...observation, operation } }
    })
    if (!announced) {
      this.requeueOwnedBy(threadId)
    }
  }

  private liveAgent(
    threadId: string,
    child: Readonly<CodexExecutionChild>,
    facts: ChildFacts,
    turnId: string
  ): AgentChildWorkLiveObservation {
    const lastMessage = ofTurn(facts.lastMessage, turnId)?.text
    const spawner = child.spawnerThreadId
    return {
      handle: { idKind: 'thread_id', id: threadId, runId: turnId },
      kind: 'agent',
      // A spawned child may outlive the turn that spawned it.
      residency: 'background',
      state: facts.waiting ? 'waiting' : 'working',
      ...(child.label ? { description: child.label } : {}),
      ...(child.model ? { model: child.model } : {}),
      ...(child.effort ? { effort: child.effort } : {}),
      ...(facts.totalTokens !== undefined ? { totalTokens: facts.totalTokens } : {}),
      ...(lastMessage ? { lastMessage } : {}),
      ...(spawner && spawner !== this.primaryThreadId ? { ownerId: spawner } : {}),
      // `turn/interrupt` reaches a child thread's turn on every Codex Orca runs.
      stoppable: true
    }
  }

  private publish(facts: ChildFacts, fingerprint: string, edge: CodexPendingChildWork): boolean {
    if (facts.published !== fingerprint) {
      facts.published = fingerprint
      this.pending.push(edge)
      return true
    }
    return false
  }

  // Reassert ownership for work admitted before its owner's record existed.
  private requeueOwnedBy(threadId: string): void {
    this.queueCommands(this.liveCommands(threadId))
    for (const spawned of this.executions.workingSpawnedBy(threadId)) {
      const facts = this.facts.get(spawned.agentThreadId)
      if (facts?.published !== undefined) {
        facts.published = undefined
        this.queueChild(spawned.agentThreadId)
      }
    }
  }

  private factsFor(threadId: string): ChildFacts {
    const existing = this.facts.get(threadId)
    if (existing) {
      return existing
    }
    const facts: ChildFacts = { openCalls: new Map(), waiting: false }
    this.facts.set(threadId, facts)
    return facts
  }
}
