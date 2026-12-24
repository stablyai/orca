import type {
  AgentChildWorkKind,
  AgentChildWorkOperation,
  AgentChildWorkOutcome
} from '../../../shared/agent-status/child-work/agent-status-child-work'
import type {
  AgentChildWorkEvidence,
  AgentChildWorkLiveObservation
} from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  taskAliasId,
  taskText,
  taskUsageTotalTokens
} from '../background-tasks/claude-background-task-frames'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from '../structured/lifecycle/claude-structured-session-event'
import { deriveToolInputPreview } from '../../../shared/agent-hook-listener/tool-input-preview'
import {
  claudeRecord,
  claudeToolResultId,
  claudeToolUses,
  readClaudeMessageEnvelope,
  type ClaudeToolUse
} from '../structured/journal/claude-structured-item-translation'

export type EndedClaudeTask = {
  run: string | undefined
  outcome: AgentChildWorkOutcome
  task?: DecodedClaudeTask
  /** What the ending said, restated if a wake that guessed past it expires. */
  reported?: { lastMessage?: string; totalTokens?: number }
}

export type DecodedClaudeTask = {
  kind: AgentChildWorkKind
  backgrounded: boolean
  /** Monitors stay monitoring until the provider reports them running. */
  running: boolean
  name?: string
  description?: string
  toolUseId?: string
  parentTaskId?: string
  /** Canonical `orca orchestration` wait or worker-start command, when known from its tool call. */
  orchestrationCommand?: string
  /** A foreground command still live after the call that waited on it ended: maybe running, maybe
   *  its ending was lost. A later live frame from the provider clears it. */
  uncertain?: true
  /** The tool call that started it has had its result: a foreground command must have ended by then. */
  answered?: true
}

export function claudeChildWorkObservation(
  id: string,
  task: DecodedClaudeTask,
  facts: ClaudeTaskFacts,
  observedAt: number,
  waiting: boolean
): AgentChildWorkLiveObservation {
  const operation: AgentChildWorkOperation | undefined = facts.toolName
    ? { toolName: facts.toolName, basis: 'reported', observedAt }
    : task.orchestrationCommand
      ? {
          toolName: 'Bash',
          input: task.orchestrationCommand,
          basis: 'reported',
          observedAt
        }
      : undefined
  return {
    handle: {
      idKind: 'task_id',
      id,
      ...(task.toolUseId !== undefined ? { runId: task.toolUseId } : {})
    },
    ...(task.parentTaskId ? { ownerId: task.parentTaskId } : {}),
    kind: task.kind,
    residency: task.backgrounded ? 'background' : 'foreground',
    state: waiting
      ? 'waiting'
      : task.uncertain
        ? 'unverifiable'
        : task.running || task.kind !== 'monitor'
          ? 'working'
          : 'monitoring',
    ...(task.name ? { name: task.name, agentType: task.name } : {}),
    ...(task.description ? { description: task.description } : {}),
    ...(facts.totalTokens !== undefined ? { totalTokens: facts.totalTokens } : {}),
    ...(operation ? { operation } : {}),
    ...(facts.lastMessage ? { lastMessage: facts.lastMessage } : {}),
    // Only background tasks expose a stop target.
    stoppable: task.backgrounded
  }
}

export type ClaudeTaskFacts = {
  toolName?: string
  lastMessage?: string
  totalTokens?: number
}

export function claudeChildWorkOutcome(status: unknown): AgentChildWorkOutcome {
  switch (status) {
    case 'completed':
      return 'succeeded'
    case 'failed':
      return 'failed'
    case 'killed':
    case 'stopped':
      return 'cancelled'
    default:
      return 'unknown'
  }
}

export function claudeTaskProgressFacts(message: Record<string, unknown>): ClaudeTaskFacts {
  const toolName = taskText(message.last_tool_name)
  const lastMessage = taskText(message.summary)
  const totalTokens = taskUsageTotalTokens(message)
  return {
    ...(toolName ? { toolName } : {}),
    ...(lastMessage ? { lastMessage } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {})
  }
}

/** Ownership follows the spawn call; the session agent has no child owner. */
export function withClaudeChildWorkOwners(
  evidence: AgentChildWorkEvidence[],
  ownerOf: ((toolUseId: string) => string | null) | undefined
): AgentChildWorkEvidence[] {
  if (!ownerOf) {
    return evidence
  }
  const owned = (child: AgentChildWorkLiveObservation): AgentChildWorkLiveObservation => {
    if (child.ownerId !== undefined) {
      return child
    }
    const ownerId = child.handle.runId === undefined ? null : ownerOf(child.handle.runId)
    return ownerId !== null && ownerId !== child.handle.id ? { ...child, ownerId } : child
  }
  return evidence.map((edge) =>
    edge.type === 'live' ? { ...edge, child: owned(edge.child) } : edge
  )
}

/** Names the turn whose call started each run; a guess from the task's earlier runs could release a run early. */
function withClaudeTaskOrigins(
  evidence: AgentChildWorkEvidence[],
  originOf: ((taskId?: string, toolUseId?: string) => string | undefined) | undefined
): AgentChildWorkEvidence[] {
  return evidence.map((edge) => {
    const originTurnItemId =
      edge.type === 'live' ? originOf?.(undefined, edge.child.handle.runId) : undefined
    return edge.type === 'live' && originTurnItemId
      ? { ...edge, child: { ...edge.child, originTurnItemId } }
      : edge
  })
}

export function claudeSpawnResultModel(
  frame: Record<string, unknown>
): { taskId: string; toolUseId: string; model: string } | null {
  const result = claudeRecord(frame.tool_use_result)
  const taskId = taskAliasId(result?.agentId)
  const model = taskText(result?.resolvedModel)
  if (!taskId || !model || model === '<synthetic>') {
    return null
  }
  // A single tool_use_result cannot be attributed across multiple results.
  const content = readClaudeMessageEnvelope(frame)?.content
  const part = content?.length === 1 ? claudeRecord(content[0]) : null
  const toolUseId = part?.type === 'tool_result' ? taskAliasId(part.tool_use_id) : undefined
  return toolUseId ? { taskId, toolUseId, model } : null
}

/** The caller's spawn result is not the child's own tool operation. */
export function claudeChildOperation(
  message: Record<string, unknown>,
  activityOf:
    | ((parentToolUseId: string) => { agentId: string; openTool: ClaudeToolUse | null })
    | undefined,
  observedAt: number
): AgentChildWorkEvidence[] {
  const envelope = activityOf ? readClaudeMessageEnvelope(message) : null
  const parentRef = envelope?.parentToolUseId
  if (!envelope || !parentRef || !activityOf) {
    return []
  }
  const toolTraffic =
    claudeToolUses(envelope).length > 0 ||
    envelope.content.some((value) => {
      const part = claudeRecord(value)
      const toolUseId = claudeToolResultId(part)
      return toolUseId !== null && toolUseId !== parentRef
    })
  if (!toolTraffic) {
    return []
  }
  const { agentId, openTool } = activityOf(parentRef)
  const model = claudeChildMessageModel(message)
  // A returned call stays the child's latest work until its next call or its ending; clearing it
  // here blanked the roster line between every call of a subagent that only runs tools.
  if (!openTool && !model) {
    return []
  }
  const input = openTool ? deriveToolInputPreview(openTool.name, openTool.input) : undefined
  return [
    {
      type: 'operation',
      observedAt,
      childId: agentId,
      operation: openTool
        ? { toolName: openTool.name, ...(input ? { input } : {}), basis: 'open', observedAt }
        : null,
      ...(model ? { model } : {})
    }
  ]
}

/** Claude names the model on each assistant message; `<synthetic>` marks Claude Code's own repair text. */
function claudeChildMessageModel(frame: Record<string, unknown>): string | undefined {
  const model = frame.type === 'assistant' ? claudeRecord(frame.message)?.model : undefined
  return typeof model === 'string' && model.trim() && model !== '<synthetic>' ? model : undefined
}

/** Waiting requires both a written journal card and a registry request still awaiting an answer. */
function claudeWaitingChildIds(
  session: Pick<ClaudeSession, 'prompts' | 'translator'>
): Set<string> {
  const waiting = new Set<string>()
  for (const card of session.translator?.journalPrompts.openCards() ?? []) {
    if (session.prompts.awaitsAnswer(card.promptKey)) {
      waiting.add(card.asker)
    }
  }
  return waiting
}

/** Wait for deferred sinks to write the prompt card. */
export function claudePromptCardWritten(
  session: Pick<ClaudeSession, 'translator'> | null | undefined,
  event: ClaudeStructuredSessionEvent
): Promise<void> | undefined {
  return event.type === 'prompt'
    ? session?.translator?.journalPrompts.whenWritten(event.prompt.promptKey)
    : undefined
}

/** Drain after journaling the frame; stamp evidence with the host clock. */
export function drainClaudeChildWork(
  session: Pick<ClaudeSession, 'childWork' | 'translator' | 'prompts'> | null | undefined,
  message: Record<string, unknown> | null,
  observedAt: number
): AgentChildWorkEvidence[] {
  if (!session) {
    return []
  }
  // Recheck cards and answer state so waits end when a card closes or its answer starts.
  session.childWork.observeWaiting(claudeWaitingChildIds(session))
  const drained = withClaudeTaskOrigins(
    withClaudeChildWorkOwners(
      session.childWork.drain(observedAt),
      session.translator?.childToolOwner
    ),
    session.translator?.taskOrigin
  )
  const operation = message
    ? claudeChildOperation(message, session.translator?.childActivity, observedAt)
    : []
  // Runs per streamed frame, which almost always has neither.
  return operation.length === 0 ? drained : [...drained, ...operation]
}
