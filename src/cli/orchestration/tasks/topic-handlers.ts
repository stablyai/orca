import type { CommandHandler } from '../../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { printOrchestrationReceipt } from '../agent-view'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import {
  resolveCoordinatorTerminalHandle,
  runScopedSessionCaller
} from '../identity/terminal-identity'

type TopicPolicy = {
  taskId: string
  runId: string
  publishes: string[]
  subscribes: string[]
}

/** Format one Task topic policy as a concise single-line summary. */
function formatTopicPolicyLine(policy: TopicPolicy, prefix = ''): string {
  return `${prefix}${policy.taskId}: publishes [${policy.publishes.join(', ')}], subscribes [${policy.subscribes.join(', ')}]`
}

export const ORCHESTRATION_TOPIC_HANDLERS: Record<string, CommandHandler> = {
  'orchestration topic-set': async ({ flags, client, cwd, json }) => {
    // Validate flags before the caller lookup so a bad flag fails without any RPC.
    const params = {
      task: getRequiredStringFlag(flags, 'task'),
      publishes: getRequiredStringFlag(flags, 'publishes'),
      subscribes: getRequiredStringFlag(flags, 'subscribes'),
      run: getPresentNonBlankStringFlag(flags, 'run')
    }
    const callerTerminalHandle = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await callOrchestrationMutation<{ policy: TopicPolicy }>(
      client,
      flags,
      'orchestration.topicSet',
      { ...params, callerTerminalHandle }
    )
    printOrchestrationReceipt(result, { flags, json }, (value) =>
      formatTopicPolicyLine(value.policy, 'Updated topic policy for ')
    )
  },

  'orchestration topic-show': async ({ flags, client, cwd, json }) => {
    const task = getRequiredStringFlag(flags, 'task')
    const run = getPresentNonBlankStringFlag(flags, 'run')
    const callerTerminalHandle = run
      ? runScopedSessionCaller(flags)
      : await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await client.call<{ policy: TopicPolicy }>('orchestration.topicShow', {
      task,
      run,
      callerTerminalHandle
    })
    printOrchestrationReceipt(result, { flags, json }, (value) =>
      formatTopicPolicyLine(value.policy)
    )
  }
}
