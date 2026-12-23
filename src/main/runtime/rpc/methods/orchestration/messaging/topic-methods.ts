import type { RunRow, TaskRow } from '../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { parseTopicList } from '../../../../orchestration/addressing/groups/topic-protocol'
import {
  TopicSetParams,
  TopicShowParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import {
  defineOrchestrationMethod,
  type OrchestrationAccessRuleInput
} from '../access/orchestration-method-access'
import { coordinatedRunAccess, inspectedRunAccess } from '../access/run-access-rules'

type TopicSetGrant = {
  run: RunRow
  task: TaskRow
  publishes: string[]
  subscribes: string[]
}

type TopicShowGrant = {
  run: RunRow
  task: TaskRow
}

/** Validate topic syntax, coordinator authority, and Run ownership before mutating a Task topic policy. */
function topicSetAccess(
  input: OrchestrationAccessRuleInput<{
    task: string
    publishes: string
    subscribes: string
    run?: string
  }>
): TopicSetGrant {
  const publishes = parseTopicList(input.params.publishes)
  const subscribes = parseTopicList(input.params.subscribes)
  const { run } = coordinatedRunAccess(input)
  const task = input.ctx.runtime.getOrchestrationDb().getTask(input.params.task)
  if (!task || task.run_id !== run.id) {
    throw new OrchestrationError(
      'task_not_found',
      `Task ${input.params.task} was not found in Run ${run.id}.`
    )
  }
  return { run, task, publishes, subscribes }
}

/** Verify Run inspection access and Task ownership before reading a Task topic policy. */
function topicShowAccess(
  input: OrchestrationAccessRuleInput<{ task: string; run?: string }>
): TopicShowGrant {
  const { run } = inspectedRunAccess(input)
  const task = input.ctx.runtime.getOrchestrationDb().getTask(input.params.task)
  if (!task || task.run_id !== run.id) {
    throw new OrchestrationError(
      'task_not_found',
      `Task ${input.params.task} was not found in Run ${run.id}.`
    )
  }
  return { run, task }
}

export const ORCHESTRATION_TOPIC_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.topicSet',
    permission: 'workspace',
    share: 'not-shared',
    params: TopicSetParams,
    access: {
      kind: 'writes',
      caller: 'callerTerminalHandle',
      targets: { task: 'task', run: 'run' },
      rule: topicSetAccess
    },
    handler: (_params, { runtime }, { run, task, publishes, subscribes }) => {
      const db = runtime.getOrchestrationDb()
      const policy = db.setTaskTopicPolicy({
        taskId: task.id,
        runId: run.id,
        publishes,
        subscribes
      })
      return { policy }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.topicShow',
    permission: 'workspace',
    share: 'not-shared',
    params: TopicShowParams,
    access: {
      kind: 'reads',
      caller: 'callerTerminalHandle',
      targets: { task: 'task', run: 'run' },
      rule: topicShowAccess
    },
    handler: (_params, { runtime }, { run, task }) => {
      const db = runtime.getOrchestrationDb()
      return {
        policy: db.getTaskTopicPolicy(task.id) ?? {
          taskId: task.id,
          runId: run.id,
          publishes: [],
          subscribes: []
        }
      }
    }
  })
]
