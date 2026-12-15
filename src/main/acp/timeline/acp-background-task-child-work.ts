import type {
  AgentChildWorkEvidence,
  AgentChildWorkEvidenceHandle
} from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { isSettledBackgroundTaskState } from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import { AGENT_CHILD_WORK_ID_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'

// Keep task Stop handles distinct from subagent handles.
const TASK_ID_PREFIX = 'acp-task:'

export function acpBackgroundTaskHandle(taskId: string): AgentChildWorkEvidenceHandle {
  return { idKind: 'task_id', id: `${TASK_ID_PREFIX}${taskId}` }
}

export function acpBackgroundTaskRemovedEvidence(
  taskIds: readonly string[],
  observedAt: number
): AgentChildWorkEvidence[] {
  return taskIds.flatMap((taskId) => {
    const handle = acpBackgroundTaskHandle(taskId)
    return handle.id.length > AGENT_CHILD_WORK_ID_MAX_LENGTH
      ? []
      : [{ type: 'removed' as const, observedAt, handle }]
  })
}

export function acpBackgroundTaskStopId(childId: string): string | undefined {
  return childId.startsWith(TASK_ID_PREFIX) ? childId.slice(TASK_ID_PREFIX.length) : undefined
}

function backgroundTaskBlocks(event: ProviderTimelineEvent) {
  return event.type === 'item.update' && 'body' in event && event.body.kind === 'message'
    ? event.body.blocks.filter(isBackgroundTaskBlock)
    : []
}

export function isAcpBackgroundTaskChildWorkEvent(event: ProviderTimelineEvent): boolean {
  return backgroundTaskBlocks(event).length > 0
}

export function acpBackgroundTaskChildWork(
  event: ProviderTimelineEvent,
  observedAt: number,
  stoppable: boolean,
  /** Tasks Orca inferred and cannot stop must not hold the session busy. */
  inferred: (taskId: string) => boolean = () => false
): AgentChildWorkEvidence[] {
  return backgroundTaskBlocks(event).flatMap((block): AgentChildWorkEvidence[] => {
    const handle = acpBackgroundTaskHandle(block.taskId)
    if (handle.id.length > AGENT_CHILD_WORK_ID_MAX_LENGTH) {
      return []
    }
    if (isSettledBackgroundTaskState(block.state)) {
      return [{ type: 'removed', observedAt, handle }]
    }
    if (inferred(block.taskId)) {
      return []
    }
    return [
      {
        type: 'live',
        observedAt,
        child: {
          handle,
          kind: block.kind,
          residency: 'background',
          state:
            block.state === 'monitoring' || block.state === 'waiting' ? block.state : 'working',
          ...(block.label ? { description: block.label } : {}),
          stoppable
        }
      }
    ]
  })
}
