import { ROUTING_TASKS, ROUTING_TASK_LABELS, isRoutingTask } from './model-routing-policy'
import type { SessionOptionDescriptor } from '../native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionOptionState } from '../agent-session/options/structured-agent-session-options'

export function modelRoutingTaskOption(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor[] {
  if (state.routingTask === undefined) {
    return []
  }
  const current = state.routingTask
  return [
    {
      id: 'routingTask',
      label: 'Task policy',
      category: 'mode',
      description:
        'Automatic choices use the approved models in Settings → Accounts. Pick a model to pin this chat.',
      kind: {
        type: 'select',
        currentValue: isRoutingTask(current) ? current : 'pinned',
        choices: [
          { value: 'pinned', label: 'Pinned model' },
          ...ROUTING_TASKS.map((task) => ({ value: task, label: ROUTING_TASK_LABELS[task] }))
        ]
      },
      valueSource: 'applied',
      transport: 'agent-session',
      settable: true
    }
  ]
}
