// Pure helpers for translating Muse MSP subagent child notifications and outcomes.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalProducerLinkage
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH,
  type AgentChildWorkOutcome
} from '#shared/agent-status/child-work/agent-status-child-work'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { AGENT_STATUS_TOOL_INPUT_MAX_LENGTH } from '#shared/agent-status/contracts/agent-status-field-normalization'
import {
  deriveFallbackToolInputPreview,
  deriveToolInputPreview
} from '#shared/agent-hook-listener/tool-input-preview'
import { normalizeChildWorkText } from '#shared/agent-status/child-work/agent-status-child-work-value-guards'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  isMspRecord,
  mspItemSchema,
  type MspItem,
  type MspTokenUsage,
  type MspWorkflowChild
} from './msp-protocol'

export type TrackedSubagent = {
  subagentId: string
  childSessionId?: string
  parentSubagentId?: string
  label: string
  agentType?: string
  ended: boolean
  subscribed: boolean
  lastTextByItem: Map<string, string>
  lastFinalReply?: string
}

export function sumMspTokens(usage: MspTokenUsage | undefined): number | undefined {
  if (!usage) {
    return undefined
  }
  const total = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
  return total > 0 ? total : undefined
}

export function mapSubagentOutcome(
  item: Pick<MspItem, 'status' | 'controlStatus'>
): AgentChildWorkOutcome | undefined {
  if (item.status === 'completed') {
    return 'succeeded'
  }
  if (item.status === 'failed') {
    return 'failed'
  }
  if (item.status === 'cancelled' || item.controlStatus === 'closed') {
    return 'cancelled'
  }
  return undefined
}

export function mapWorkflowChildOutcome(
  child: MspWorkflowChild
): AgentChildWorkOutcome | undefined {
  const terminal = child.terminal ?? child.status
  if (child.failureKind || terminal === 'failed') {
    return 'failed'
  }
  if (terminal === 'completed') {
    return 'succeeded'
  }
  if (terminal === 'cancelled') {
    return 'cancelled'
  }
  return undefined
}

export function safeParseMspArgs(raw: string | undefined): unknown {
  if (!raw) {
    return {}
  }
  try {
    return JSON.parse(raw)
  } catch {
    return { raw }
  }
}

function translateChildDelta(
  record: Record<string, unknown>,
  tracked: TrackedSubagent,
  producer: AgentJournalProducerLinkage,
  join: ProviderTimelineJoin
): ProviderTimelineEvent[] {
  const itemId = typeof record.itemId === 'string' ? record.itemId : null
  const field = typeof record.field === 'string' ? record.field : null
  const delta = typeof record.delta === 'string' ? record.delta : null
  if (!itemId || !field || !delta) {
    return []
  }
  if (field === 'text') {
    const prev = tracked.lastTextByItem.get(itemId) ?? ''
    const maxLen = AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH * 4
    if (prev.length < maxLen) {
      tracked.lastTextByItem.set(itemId, (prev + delta).slice(0, maxLen))
    }
    return [
      {
        type: 'text.delta',
        item: { id: `child:${tracked.subagentId}:${itemId}` },
        channel: 'assistant',
        text: delta,
        producer,
        join
      }
    ]
  }
  if (field.startsWith('summary')) {
    return [
      {
        type: 'text.delta',
        item: { id: `child:${tracked.subagentId}:${itemId}:reasoning` },
        channel: 'reasoning',
        text: delta,
        producer,
        join
      }
    ]
  }
  return []
}

function translateChildToolCall(input: {
  method: 'item/started' | 'item/updated' | 'item/completed'
  item: MspItem
  tracked: TrackedSubagent
  producer: AgentJournalProducerLinkage
  join: ProviderTimelineJoin
  at: number
  emitEvidence: (evidence: AgentChildWorkEvidence) => void
}): ProviderTimelineEvent[] {
  const { method, item, tracked, producer, join, at, emitEvidence } = input
  const toolName = item.tool ?? 'tool'
  const parsedInput = safeParseMspArgs(item.args)
  const state =
    method === 'item/completed'
      ? item.status === 'failed' || item.status === 'cancelled'
        ? 'failed'
        : 'completed'
      : 'running'
  if (state === 'running') {
    const preview =
      item.bashTitle ??
      deriveToolInputPreview(toolName, parsedInput) ??
      deriveFallbackToolInputPreview(parsedInput)
    const normalized = normalizeChildWorkText(preview, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
    emitEvidence({
      type: 'operation',
      observedAt: at,
      childId: tracked.subagentId,
      operation: {
        toolName,
        ...(normalized ? { input: normalized } : {}),
        basis: 'open',
        observedAt: at
      }
    })
  } else {
    emitEvidence({
      type: 'operation',
      observedAt: at,
      childId: tracked.subagentId,
      operation: null
    })
  }
  const eventType =
    method === 'item/started'
      ? 'item.open'
      : method === 'item/completed'
        ? 'item.close'
        : 'item.update'
  return [
    {
      type: eventType,
      item: `child:${tracked.subagentId}:tool:${item.callId ?? item.itemId}`,
      body: {
        kind: 'tool-call',
        name: toolName,
        input: parsedInput,
        ...(item.callId ? { callId: item.callId } : {}),
        state,
        ...(item.status === 'cancelled' ? { endedAs: 'interrupted' as const } : {}),
        ...(item.visibleOutput !== undefined ? { output: journalPayload(item.visibleOutput) } : {})
      },
      producer,
      join
    }
  ]
}

export function translateSubagentChildNotification(input: {
  rootSessionId: string
  tracked: TrackedSubagent
  method: string
  params: unknown
  at: number
  onNestedSubagent: (item: MspItem, at: number) => ProviderTimelineEvent[]
  emitEvidence: (evidence: AgentChildWorkEvidence) => void
}): ProviderTimelineEvent[] {
  const { rootSessionId, tracked, method, params, at, onNestedSubagent, emitEvidence } = input
  if (!isMspRecord(params)) {
    return []
  }
  const producer: AgentJournalProducerLinkage = {
    agentId: tracked.subagentId,
    producerKind: 'agent',
    ...(tracked.parentSubagentId ? { parentAgentId: tracked.parentSubagentId } : {})
  }
  const join: ProviderTimelineJoin = { thread: rootSessionId, scope: AGENT_JOURNAL_THREAD_SCOPE }

  if (method === 'item/delta') {
    return translateChildDelta(params, tracked, producer, join)
  }
  if (method !== 'item/started' && method !== 'item/updated' && method !== 'item/completed') {
    return []
  }
  const parsedItem = mspItemSchema.safeParse(params.item)
  if (!parsedItem.success) {
    return []
  }
  const item = parsedItem.data

  if (item.kind === 'subagent') {
    return onNestedSubagent(
      { ...item, parentSubagentId: item.parentSubagentId ?? tracked.subagentId },
      at
    )
  }
  if (item.kind === 'agentMessage') {
    const key = `child:${tracked.subagentId}:${item.itemId}`
    if (method === 'item/completed') {
      const finalText = item.text ?? tracked.lastTextByItem.get(item.itemId)
      tracked.lastTextByItem.delete(item.itemId)
      if (finalText?.trim()) {
        tracked.lastFinalReply = sliceAtCodeUnitLimit(
          finalText.trim(),
          AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH
        )
      }
      return [
        { type: 'text.close', item: { id: key }, ...(item.text ? { text: item.text } : {}), join }
      ]
    }
    if (item.text) {
      tracked.lastTextByItem.set(item.itemId, item.text)
      return [
        {
          type: 'text.delta',
          item: { id: key },
          channel: 'assistant',
          text: item.text,
          producer,
          join
        }
      ]
    }
    return []
  }
  if (item.kind === 'reasoning') {
    const key = `child:${tracked.subagentId}:${item.itemId}:reasoning`
    const text = item.summary?.join('\n\n') ?? item.text
    if (method === 'item/completed') {
      return [{ type: 'text.close', item: { id: key }, ...(text ? { text } : {}), join }]
    }
    return text
      ? [{ type: 'text.delta', item: { id: key }, channel: 'reasoning', text, producer, join }]
      : []
  }
  if (item.kind === 'toolCall') {
    return translateChildToolCall({ method, item, tracked, producer, join, at, emitEvidence })
  }
  return []
}
