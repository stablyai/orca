// A chat's worker status rules (an open ask is its coordinator's), for the tray, Activity and bot feed.
import { translate } from '@/i18n/i18n'
import { mapAgentStatusStateToVisualStatus } from '@/lib/agent-status/aggregation/worktree-agent-status'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { AgentMessageSenderView } from '../../../shared/agent-session/view/messages/agent-message-presentation'
import { isAgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import type { WorktreeStatus } from '../../../shared/worktree/row-display/worktree-status-rollup'
import {
  sessionWorkerAgentState,
  sessionWorkerAsksCoordinator,
  sessionWorkerIsRunning,
  type OrchestrationSessionWorker
} from '../../../shared/orchestration-session-workers'

export type SessionWorkerStatusGroup = 'needsYou' | 'working' | 'idle' | 'failed'

export type SessionWorkerLook = {
  status: WorktreeStatus
  group: SessionWorkerStatusGroup
  /** Resting on its coordinator's answer: an idle worker with a reason, never one needing you. */
  asksCoordinator: boolean
  /** Its turn is over and it waits on background tasks it started. */
  waitsOnBackground: boolean
}

function dotStatus(dot: NonNullable<AgentMessageSenderView['dot']>): WorktreeStatus {
  switch (dot) {
    case 'blocked':
    case 'waiting':
      return 'permission'
    case 'idle':
      return 'inactive'
    case 'unverifiable':
      return 'unconfirmed'
    case 'working':
    case 'monitoring':
    case 'interrupted':
    case 'failed':
    case 'done':
    case 'unconfirmed':
    case 'permission':
      return dot
  }
}

function workerPartyStatus(party: {
  dot: AgentMessageSenderView['dot']
  status: string
  taskFailed: boolean
}): WorktreeStatus {
  if (party.dot) {
    return dotStatus(party.dot)
  }
  const status = isAgentStatusState(party.status)
    ? mapAgentStatusStateToVisualStatus(party.status)
    : 'inactive'
  // A settled assignment whose task failed is a failure, not a quiet finish.
  return status === 'done' && party.taskFailed ? 'failed' : status
}

function workerStatusGroup(status: WorktreeStatus): SessionWorkerStatusGroup {
  switch (status) {
    case 'permission':
      return 'needsYou'
    case 'working':
    case 'monitoring':
      return 'working'
    case 'failed':
      return 'failed'
    case 'active':
    case 'done':
    case 'inactive':
    case 'interrupted':
    case 'unconfirmed':
      return 'idle'
  }
}

export function sessionWorkerLook(
  worker: Pick<
    OrchestrationSessionWorker,
    'state' | 'activity' | 'pendingQuestion' | 'backgroundWait'
  >
): SessionWorkerLook {
  const open = sessionWorkerIsRunning(worker)
  const status = workerPartyStatus({
    // What the host verdict knows that an agent state cannot: lost contact, or an exit before it reported.
    dot:
      worker.state === 'unverifiable'
        ? 'unverifiable'
        : worker.state === 'stopped'
          ? 'interrupted'
          : undefined,
    status: open ? sessionWorkerAgentState(worker) : 'done',
    taskFailed: worker.state === 'failed'
  })
  return {
    status,
    group: workerStatusGroup(status),
    asksCoordinator: sessionWorkerAsksCoordinator(worker),
    waitsOnBackground: open && worker.backgroundWait !== undefined
  }
}

/** Words for a worker that is not mid-turn, in place of its ticking time. */
export function sessionWorkerRestingLabel(look: SessionWorkerLook, coordinator: string): string {
  if (look.asksCoordinator) {
    return translate('bots.activity.askedCoordinator', 'Asked {{name}} a question', {
      name: coordinator
    })
  }
  if (look.waitsOnBackground && look.group === 'idle') {
    return translate('bots.activity.waitsOnBackground', 'Waiting on its background task')
  }
  switch (look.group) {
    case 'needsYou':
      return translate('bots.activity.needsYou', 'Needs you')
    case 'idle':
      return translate('bots.activity.idle', 'Idle')
    case 'failed':
    case 'working':
      // Why: the pulse icon already says monitoring; the row reads as plain Working.
      return getWorktreeStatusLabel(look.status === 'monitoring' ? 'working' : look.status)
  }
}
