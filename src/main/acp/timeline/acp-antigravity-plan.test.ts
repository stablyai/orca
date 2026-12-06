import { expect, it } from 'vitest'
import { normalizeNativeChatTaskList } from '../../../shared/native-chat/input/task-lists/native-chat-task-list'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

it('projects Antigravity tool and ACP plan snapshots into task cards', () => {
  const sessionId = 'agy-session'
  const translator = new AcpTimelineTranslator({ sessionId, dialect: ANTIGRAVITY_ACP_DIALECT })
  translator.openPrompt('send-1', 1)
  const entries = [{ content: 'Review', priority: 'medium', status: 'in_progress' }]
  const list = { tasks: [{ content: 'Review', status: 'in_progress' }] }
  function cards(update: Record<string, unknown>) {
    return translator.notification('session/update', { sessionId, update }, 10).flatMap((event) =>
      'item' in event && 'body' in event && event.body.kind === 'tool-call'
        ? [
            {
              item: event.item,
              list: normalizeNativeChatTaskList(event.body.name, event.body.input)
            }
          ]
        : []
    )
  }
  expect(
    cards({
      sessionUpdate: 'tool_call',
      toolCallId: 'steps',
      name: 'update_steps',
      title: 'Update steps',
      status: 'completed',
      rawInput: { steps: [{ title: 'Review', status: 'in_progress' }] }
    })
  ).toContainEqual({ item: 'tool:steps', list })
  expect(cards({ sessionUpdate: 'plan', entries }).map((card) => card.list)).toEqual([list])
  expect(
    cards({ sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'p', entries } })
  ).toEqual([{ item: 'acp-plan:p', list }])
  expect(cards({ sessionUpdate: 'plan_removed', planId: 'p' })).toEqual([
    { item: 'acp-plan:p', list: { tasks: [] } }
  ])
})
