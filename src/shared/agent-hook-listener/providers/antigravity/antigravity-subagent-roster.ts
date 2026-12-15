import {
  AGENT_MODEL_MAX_LENGTH,
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH,
  normalizeOptionalField
} from '../../../agent-status/contracts/agent-status-field-normalization'
import {
  AGENT_SUBAGENT_ID_MAX_LENGTH,
  type AgentSubagentSnapshot
} from '../../../agent-status/contracts/agent-status-subagent-snapshot'
import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork, AntigravityTrackedSubagent } from '../../listener-event'
import { deriveFallbackToolInputPreview, deriveToolInputPreview } from '../../tool-input-preview'
import {
  isAntigravityFeedbackTool,
  isAntigravityStopStillBusy,
  isAntigravitySwarmWaitTool
} from './antigravity-event-rules'
import { readAntigravityToolCall } from './antigravity-tool-fields'

const MAX_TRACKED_SUBAGENTS = 64

/** Bounds an Antigravity child/worker identifier to the subagent snapshot wire cap (64 chars). */
export function normalizeAntigravitySubagentId(rawId: string | undefined): string | undefined {
  const trimmed = rawId?.trim()
  if (!trimmed) {
    return undefined
  }
  if (trimmed.length <= AGENT_SUBAGENT_ID_MAX_LENGTH) {
    return trimmed
  }
  const leaf = trimmed.split('/').at(-1)?.trim()
  if (leaf && leaf.length <= AGENT_SUBAGENT_ID_MAX_LENGTH) {
    return leaf
  }
  return trimmed.slice(-AGENT_SUBAGENT_ID_MAX_LENGTH)
}

function formatToolActivity(
  toolName: string | undefined,
  toolInputSource: unknown
): string | undefined {
  if (!toolName) {
    return undefined
  }
  const preview =
    deriveToolInputPreview(toolName, toolInputSource) ??
    deriveFallbackToolInputPreview(toolInputSource)
  return preview ? `${toolName}: ${preview}` : toolName
}

function feedbackCallKey(toolName: string, callId: string | undefined): string {
  return callId ? `id:${callId}` : `tool:${toolName}`
}

export function upsertAntigravitySubagent(
  work: AntigravityChildWork,
  rawId: string,
  fields: {
    name?: string
    agentType?: string
    model?: string
    activity?: string
    state: AntigravityTrackedSubagent['state']
  },
  now = Date.now()
): AntigravityTrackedSubagent | undefined {
  const id = normalizeAntigravitySubagentId(rawId)
  if (!id) {
    return undefined
  }
  const roster = (work.subagentRoster ??= new Map())
  const existing = roster.get(id)
  const name = normalizeOptionalField(fields.name, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
  const agentType = normalizeOptionalField(fields.agentType, AGENT_TYPE_MAX_LENGTH)
  const model = normalizeOptionalField(fields.model, AGENT_MODEL_MAX_LENGTH)
  const activity = normalizeOptionalField(fields.activity, AGENT_TYPE_MAX_LENGTH)
  if (existing) {
    existing.state = fields.state
    if (name !== undefined) {
      existing.name = name
    }
    if (agentType !== undefined) {
      existing.agentType = agentType
    }
    if (model !== undefined) {
      existing.model = model
    }
    if (activity !== undefined) {
      existing.activity = activity
    }
    return existing
  }
  if (roster.size >= MAX_TRACKED_SUBAGENTS) {
    const oldest = roster.keys().next().value
    if (oldest !== undefined) {
      roster.delete(oldest)
    }
  }
  const entry: AntigravityTrackedSubagent = {
    ...(name !== undefined ? { name } : {}),
    ...(agentType !== undefined ? { agentType } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(activity !== undefined ? { activity } : {}),
    state: fields.state,
    startedAt: now
  }
  roster.set(id, entry)
  return entry
}

export function removeAntigravitySubagent(work: AntigravityChildWork, rawId: string): boolean {
  const id = normalizeAntigravitySubagentId(rawId)
  if (!id || !work.subagentRoster) {
    return false
  }
  const removed = work.subagentRoster.delete(id)
  if (work.subagentRoster.size === 0) {
    delete work.subagentRoster
  }
  return removed
}

/** Updates tracked subagent/worker metadata from a child conversation hook event. */
export function recordAntigravityChildHook(
  work: AntigravityChildWork,
  eventName: unknown,
  conversationId: string,
  hookPayload: Record<string, unknown>,
  options: { parkedBySwarmWait?: boolean } = {},
  now = Date.now()
): void {
  if (eventName === 'Stop' && !isAntigravityStopStillBusy(hookPayload)) {
    if (options.parkedBySwarmWait) {
      const entry = upsertAntigravitySubagent(work, conversationId, { state: 'idle' }, now)
      if (entry) {
        delete entry.openFeedbackTools
        delete entry.activity
      }
      return
    }
    removeAntigravitySubagent(work, conversationId)
    return
  }

  const { toolName, callId, toolInputSource } = readAntigravityToolCall(hookPayload)
  const model = readFirstString(hookPayload, ['model', 'modelId', 'model_id', 'modelName'])
  const name = readFirstString(hookPayload, [
    'member_name',
    'memberName',
    'agent_name',
    'agentName',
    'name'
  ])
  const agentType = readFirstString(hookPayload, [
    'agent_type',
    'agentType',
    'subagent_type',
    'subagentType',
    'role'
  ])
  const activity =
    eventName === 'PreToolUse' || eventName === 'PostToolUse'
      ? formatToolActivity(toolName, toolInputSource)
      : undefined

  const id = normalizeAntigravitySubagentId(conversationId)
  const existing = id ? work.subagentRoster?.get(id) : undefined
  if (eventName === 'PreInvocation' && existing?.openFeedbackTools) {
    delete existing.openFeedbackTools
  }

  let nextState: AntigravityTrackedSubagent['state'] =
    existing?.openFeedbackTools && existing.openFeedbackTools.size > 0 ? 'waiting' : 'working'

  if (isAntigravitySwarmWaitTool(toolName)) {
    if (
      eventName === 'PreToolUse' ||
      (eventName === 'PostToolUse' && !readFirstString(hookPayload, ['error']))
    ) {
      nextState = 'idle'
    } else if (eventName === 'PostToolUse') {
      nextState = 'working'
    }
  } else if (isAntigravityFeedbackTool(toolName) && toolName) {
    const key = feedbackCallKey(toolName, callId)
    if (eventName === 'PreToolUse') {
      const entry = upsertAntigravitySubagent(
        work,
        conversationId,
        { name, agentType, model, activity, state: 'waiting' },
        now
      )
      if (entry) {
        ;(entry.openFeedbackTools ??= new Set()).add(key)
      }
      return
    }
    if (eventName === 'PostToolUse' && existing?.openFeedbackTools) {
      existing.openFeedbackTools.delete(key)
      if (existing.openFeedbackTools.size === 0) {
        delete existing.openFeedbackTools
      }
      nextState =
        existing.openFeedbackTools && existing.openFeedbackTools.size > 0 ? 'waiting' : 'working'
    }
  }

  upsertAntigravitySubagent(
    work,
    conversationId,
    { name, agentType, model, activity, state: nextState },
    now
  )
}

/** Handles explicit SubagentStart / SubagentStop lifecycle hooks emitted on a pane. */
export function recordAntigravitySubagentLifecycleHook(
  work: AntigravityChildWork,
  eventName: 'SubagentStart' | 'SubagentStop',
  hookPayload: Record<string, unknown>,
  now = Date.now()
): boolean {
  const childId = readFirstString(hookPayload, [
    'agent_id',
    'agentId',
    'subagent_id',
    'subagentId',
    'childConversationId',
    'child_conversation_id'
  ])
  if (!childId) {
    return false
  }
  if (eventName === 'SubagentStop') {
    work.openSubagents?.delete(childId)
    work.swarmWaitParkedChildren?.delete(childId)
    return removeAntigravitySubagent(work, childId)
  }
  ;(work.openSubagents ??= new Set()).add(childId)
  delete work.helpersIdleAt
  upsertAntigravitySubagent(
    work,
    childId,
    {
      name: readFirstString(hookPayload, [
        'member_name',
        'memberName',
        'agent_name',
        'agentName',
        'description',
        'name'
      ]),
      agentType: readFirstString(hookPayload, [
        'agent_type',
        'agentType',
        'subagent_type',
        'subagentType',
        'role'
      ]),
      model: readFirstString(hookPayload, ['model', 'modelId', 'model_id', 'modelName']),
      state: 'working'
    },
    now
  )
  return true
}

/** Projects active (`working` / `waiting`) entries to snapshots, hiding sleeping (`idle`) workers. */
export function antigravityRosterToSnapshots(
  roster: AntigravityChildWork['subagentRoster']
): AgentSubagentSnapshot[] | undefined {
  if (!roster || roster.size === 0) {
    return undefined
  }
  const snapshots: AgentSubagentSnapshot[] = []
  for (const [id, tracked] of roster) {
    if (tracked.state !== 'working' && tracked.state !== 'waiting') {
      continue
    }
    snapshots.push({
      id,
      ...(tracked.name ? { description: tracked.name } : {}),
      ...(tracked.activity || tracked.agentType
        ? { agentType: tracked.activity ?? tracked.agentType }
        : {}),
      ...(tracked.model ? { model: tracked.model } : {}),
      state: tracked.state,
      startedAt: tracked.startedAt
    })
  }
  if (snapshots.length === 0) {
    return undefined
  }
  snapshots.sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return snapshots
}
