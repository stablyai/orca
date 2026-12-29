import type { Subscriber } from './agent-session-subscribe-input'
import type { SubscriberDeliveryPort } from './agent-session-subscriber-catch-up'
import { backgroundTaskFingerprint } from './agent-session-subscriber-frame-fields'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'
import type { AgentSessionBackgroundTaskState } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'

/** A credited reader emits on a changed fence even when its projected state is unchanged. */
function owesBackgroundTasks(
  subscriber: Subscriber,
  stateDiffers: boolean,
  fence: number
): boolean {
  return stateDiffers || (subscriber.detailCredit === true && fence !== subscriber.creditedFence)
}

/** Fence and roster (or retained rows) are sampled together when the entry runs, never at enqueue. */
export async function republishSubscriberBackgroundTasks(
  port: SubscriberDeliveryPort,
  subscriber: Subscriber,
  sessionId: string,
  hostNow: number
): Promise<void> {
  const read = port.hooks.readBackgroundTaskLane?.(sessionId)
  if (!read) {
    return
  }
  let backgroundTasks: AgentSessionBackgroundTaskState | null
  if (read.kind === 'roster') {
    const projected = subscriber.projectBackgroundTasks
      ? subscriber.projectBackgroundTasks(read.state)
      : read.state
    const differs = subscriber.backgroundTasks !== backgroundTaskFingerprint(projected)
    if (!owesBackgroundTasks(subscriber, differs, read.fence)) {
      return
    }
    backgroundTasks = read.state
  } else {
    const retained = subscriber.retainedRoster
    if (!retained) {
      return
    }
    backgroundTasks = read.refresh(retained)
    if (!owesBackgroundTasks(subscriber, backgroundTasks !== retained, read.fence)) {
      return
    }
  }
  await port.emit(subscriber, {
    type: 'batch',
    sessionId,
    batch: emptyAgentSessionBatch(subscriber.cursor),
    fence: read.fence,
    backgroundTasks,
    hostNow
  })
  subscriber.fence = read.fence
}
