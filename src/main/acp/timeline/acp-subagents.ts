// Track evidence for this provider child; the host owns durable subagent records.

import { createHash, randomUUID } from 'node:crypto'
import type { AgentChildWorkOutcome } from '../../../shared/agent-status/child-work/agent-status-child-work'
import type {
  AgentChildWorkEvidence,
  AgentChildWorkEvidenceHandle
} from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  deriveFallbackToolInputPreview,
  deriveToolInputPreview
} from '../../../shared/agent-hook-listener/tool-input-preview'
import { AGENT_STATUS_TOOL_INPUT_MAX_LENGTH } from '#shared/agent-status/contracts/agent-status-field-normalization'
import {
  AGENT_CHILD_WORK_ID_MAX_LENGTH,
  normalizeChildWorkText
} from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import { MAX_SUBAGENT_FIELD_CHARS } from '../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import { boundSubagentLabel } from '../../native-chat/agent-session-journal/item-lifecycle/journal-subagent-item'
import type {
  ProviderTimelineJoin,
  ProviderTimelineEvent
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpSubagentUpdate } from '../acp-dialects/acp-dialect'

type KnownSubagent = {
  /** Pin replies to the spawning turn. */
  placement: ProviderTimelineJoin
  /** ACP names no run, and the host keys a run's saved reply by its handle, so each started run gets its own. */
  run?: string
  replyDigest?: string
  /** Each call's last published input, so an update that says nothing new is not published again. */
  calls?: BoundedMap<string, string>
  published?: { report: string; at: number }
  /** Preserve the first terminal state; only completed runs can publish replies. */
  ended?: NativeChatSubagentState
}

/** An unchanged report still proves the subagent alive, so it is restated this often. */
const RESTATE_AFTER_MS = 60_000

type SubagentCall = { call: string; toolName: string; input: string | undefined }

const OUTCOMES: Record<
  Exclude<NativeChatSubagentState, 'working' | 'idle'>,
  AgentChildWorkOutcome
> = {
  completed: 'succeeded',
  failed: 'failed',
  stopped: 'cancelled',
  unverifiable: 'unknown'
}

export function acpSubagentOutcome(
  state: NativeChatSubagentState
): AgentChildWorkOutcome | undefined {
  return state === 'working' || state === 'idle' ? undefined : OUTCOMES[state]
}

export class AcpSubagents {
  private readonly known = new Map<string, KnownSubagent>()
  private readonly pending: AgentChildWorkEvidence[] = []
  private readonly beforeTurnEnd: AgentChildWorkEvidence[] = []
  private openCount = 0
  /** Calls that arrived before their subagent's start. */
  private readonly earlyCalls = new BoundedMap<string, SubagentCall>({ maxEntries: 128 })

  acknowledgeStop(id: string): void {
    const subagent = this.known.get(id)
    if (subagent && subagent.ended === undefined) {
      subagent.ended = 'stopped'
      subagent.calls = undefined
      this.openCount -= 1
    }
  }

  /** Include settled subagents so they cannot be reclassified as background tasks. */
  has(id: string): boolean {
    return this.known.has(id)
  }

  isEnded(id: string): boolean {
    return this.known.get(id)?.ended !== undefined
  }

  /** Whether this session ever started a subagent, ended or not. */
  get anyStarted(): boolean {
    return this.known.size > 0
  }

  /** True when any subagent has not yet ended. O(1) for hot-path queue-boundary checks. */
  get hasOpen(): boolean {
    return this.openCount > 0
  }

  get openIds(): string[] {
    return [...this.known].flatMap(([id, subagent]) => (subagent.ended ? [] : [id]))
  }

  dispose(): void {
    this.known.clear()
    this.pending.length = 0
    this.beforeTurnEnd.length = 0
    this.earlyCalls.clear()
    this.openCount = 0
  }

  drainEvidence(): AgentChildWorkEvidence[] {
    return this.pending.splice(0)
  }

  /** Queue the evidence so far ahead of the turn end that settled it. */
  publishBeforeTurnEnd(): void {
    this.beforeTurnEnd.push(...this.pending.splice(0))
  }

  drainBeforeTurnEnd(): AgentChildWorkEvidence[] {
    return this.beforeTurnEnd.splice(0)
  }

  /** The tool a running subagent called last: what every agent list shows it doing. */
  toolCalled(id: string, call: string, tool: { name: string; input: unknown }, at: number): void {
    if (!tool.name) {
      return
    }
    // Some agents name a tool by its kind, which has no input keys of its own.
    const preview =
      deriveToolInputPreview(tool.name, tool.input) ?? deriveFallbackToolInputPreview(tool.input)
    const input = normalizeChildWorkText(preview, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
    this.recordCall(id, { call, toolName: tool.name, input }, at)
  }

  private recordCall(id: string, said: SubagentCall, at: number): void {
    const subagent = this.known.get(id)
    if (!subagent) {
      this.earlyCalls.set(id, said)
      return
    }
    if (subagent.ended !== undefined) {
      return
    }
    const { call, toolName, input } = said
    subagent.calls ??= new BoundedMap({ maxEntries: 128 })
    const published = subagent.calls.get(call)
    if (published !== undefined && (input === undefined || input === published)) {
      return
    }
    subagent.calls.set(call, input ?? '')
    this.pending.push({
      type: 'operation',
      observedAt: at,
      childId: subagentHandle(id).id,
      operation: { toolName, ...(input ? { input } : {}), basis: 'open', observedAt: at }
    })
  }

  reconcile(
    id: string,
    state: NativeChatSubagentState,
    thread: string,
    at: number
  ): ProviderTimelineEvent[] {
    return this.translate([{ id, state, knownOnly: true }], { thread }, at)
  }

  translate(
    updates: readonly AcpSubagentUpdate[],
    join: ProviderTimelineJoin,
    at: number
  ): ProviderTimelineEvent[] {
    const replies: ProviderTimelineEvent[] = []
    for (const update of updates) {
      const known = this.known.get(update.id)
      if (!known && update.knownOnly === true) {
        continue
      }
      const turn = update.turn ?? join.turn
      const subagent = known ?? {
        placement: {
          ...(join.thread === undefined ? {} : { thread: join.thread }),
          ...(turn === undefined ? {} : { turn })
        }
      }
      if (!known) {
        this.openCount += 1
      }
      this.known.set(update.id, subagent)
      // Only a provider start proves a new run; a late report after reattaching must not reopen one.
      if (update.restart && (subagent.run === undefined || subagent.ended !== undefined)) {
        if (subagent.ended !== undefined) {
          this.openCount += 1
        }
        subagent.run = `acp-child-run:${randomUUID()}`
        subagent.ended = undefined
        subagent.replyDigest = undefined
        subagent.calls = undefined
      }
      const ending = update.state !== undefined && acpSubagentOutcome(update.state) !== undefined
      // Late live reports must not resurrect an ended run after the host retires its record.
      if ((ending || subagent.ended === undefined) && saysMore(subagent, update, at)) {
        this.pending.push(subagentEvidence(update, subagent.run, at))
      }
      const early = this.earlyCalls.get(update.id)
      if (early) {
        this.earlyCalls.delete(update.id)
        if (!ending) {
          this.recordCall(update.id, early, at)
        }
      }
      if (ending && subagent.ended === undefined) {
        subagent.ended = update.state
        subagent.calls = undefined
        this.openCount -= 1
      }
      if (update.result && subagent.ended === 'completed') {
        replies.push(...this.reply(update.id, subagent, update.result))
      }
    }
    return replies
  }

  private reply(id: string, subagent: KnownSubagent, text: string): ProviderTimelineEvent[] {
    const digest = createHash('sha256').update(text, 'utf16le').digest('hex')
    if (subagent.replyDigest === digest) {
      return []
    }
    subagent.replyDigest = digest
    return [
      {
        type: 'item.update',
        item: `subagent-result:${id}`,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        producer: { agentId: id, producerKind: 'agent' },
        join: subagent.placement
      }
    ]
  }
}

/** An agent can resend every subagent when one changes; only the changed ones are published. */
function saysMore(subagent: KnownSubagent, update: AcpSubagentUpdate, at: number): boolean {
  const { state, label, tokens, reply, error, ownerId } = update
  const report = JSON.stringify([state, label, tokens, reply, error, ownerId])
  const last = subagent.published
  if (!update.restart && last?.report === report && at - last.at < RESTATE_AFTER_MS) {
    return false
  }
  subagent.published = { report, at }
  return true
}

// Subagents outlive their spawning prompt.
function subagentEvidence(
  update: AcpSubagentUpdate,
  run: string | undefined,
  observedAt: number
): AgentChildWorkEvidence {
  const handle = subagentHandle(update.id, run)
  const outcome = update.state === undefined ? undefined : acpSubagentOutcome(update.state)
  if (outcome === undefined) {
    return {
      type: 'live',
      observedAt,
      child: {
        handle,
        kind: 'agent',
        residency: 'background',
        state: update.state === 'idle' ? 'idle' : 'working',
        ...(update.label !== undefined ? { description: boundSubagentLabel(update.label) } : {}),
        ...(update.tokens !== undefined ? { totalTokens: update.tokens } : {}),
        ...(update.ownerId !== undefined ? { ownerId: subagentHandle(update.ownerId).id } : {}),
        // Hashed handles cannot address provider cancellation.
        stoppable: handle.id === update.id
      },
      ...(update.restart ? { restart: true } : {})
    }
  }
  const lastMessage = update.error || update.reply
  return {
    type: 'ended',
    observedAt,
    handle,
    outcome,
    ...(lastMessage ? { lastMessage } : {}),
    ...(update.tokens !== undefined ? { totalTokens: update.tokens } : {})
  }
}

function subagentHandle(id: string, run?: string): AgentChildWorkEvidenceHandle {
  const bounded =
    id.length <= MAX_SUBAGENT_FIELD_CHARS
      ? id
      : `acp-child:${createHash('sha256').update(id).digest('hex')}`
  return {
    idKind: 'task_id',
    id: bounded,
    // Hash the smaller invocation fence while retaining the full handle.
    ...(run !== undefined
      ? { runId: run }
      : bounded.length > AGENT_CHILD_WORK_ID_MAX_LENGTH
        ? { runId: `acp-child:${createHash('sha256').update(bounded).digest('hex')}` }
        : {})
  }
}
