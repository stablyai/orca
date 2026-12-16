import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { workerLaunchAgent } from '../../workers/launch/worker-launch-observation'
import {
  type prepareWorkerStartCard,
  recordWorkerStartOutcome
} from '../../workers/launch/worker-start-card'
import { answeredWorktreeId, FollowUpStartedOnServer, stringField } from './remote-owned-answers'

type Values = Record<string, unknown>
type Subject = { dispatchId?: string }

/** Older servers can name a new Dispatch without identifying the delivery or its predecessor. */
export function parseNamedDispatchSeed(
  subject: Subject,
  method: string,
  values: Values,
  answer: unknown
) {
  const named: Values = answer && typeof answer === 'object' ? { ...answer } : {}
  const dispatchId = stringField(named, 'dispatchId')
  const taskId = stringField(named, 'taskId')
  if (!dispatchId || !taskId) {
    return undefined
  }
  const followUpOf = stringField(named, 'followUpOf')
  const isFollowUp =
    method === 'orchestration.send' &&
    (dispatchId !== subject.dispatchId || followUpOf !== undefined)
  return {
    taskId,
    dispatchId,
    worktreeId: answeredWorktreeId(answer),
    agent: stringField(named, 'agent')?.trim() || workerLaunchAgent(named.launch),
    taskTitle: isFollowUp ? followUpTaskTitle(values) : null,
    isFollowUp,
    followUpOf
  }
}

function followUpTaskTitle(values: Values): string | null {
  const subject = stringField(values, 'subject')
  const body = stringField(values, 'body')
  return subject || body
    ? buildOrchestrationTaskDisplayMetadata({
        spec: body || subject || '',
        taskTitle: subject
      }).taskTitle || null
    : null
}

export function recordFollowUpStart(
  startCard: ReturnType<typeof prepareWorkerStartCard>,
  subject: Subject,
  values: Values,
  answer: unknown,
  seeded: { agent: string | null }
): void {
  const followUp = FollowUpStartedOnServer.safeParse(answer)
  if (!followUp.success) {
    return
  }
  const { dispatchId: startedId, taskId, delivery, followUpOf, agent, launch } = followUp.data
  recordWorkerStartOutcome(startCard, answer, {
    reusedTerminal: delivery === 'follow_up',
    dispatchId: startedId,
    taskId,
    workerAddress: `dispatch:${startedId}`,
    task: stringField(values, 'body') || stringField(values, 'subject') || '',
    agent: agent?.trim() || workerLaunchAgent(launch) || seeded.agent || null,
    followUp: {
      of: followUpOf ?? subject.dispatchId ?? startedId,
      reopened: delivery === 'reopened'
    }
  })
}
