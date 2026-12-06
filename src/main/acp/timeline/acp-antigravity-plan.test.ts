import { expect, it } from 'vitest'
import { structuredAgentSessionToolCallBlock } from '../../../shared/agent-session/view/messages/structured-agent-session-tool-call-block'
import { nativeChatDockedTaskList } from '../../../shared/native-chat/input/task-lists/native-chat-task-list-state'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

function planTranscript() {
  const sessionId = 'agy-session'
  const translator = new AcpTimelineTranslator({ sessionId, dialect: ANTIGRAVITY_ACP_DIALECT })
  translator.openPrompt('send-1', 1)
  const messages: NativeChatMessage[] = []
  function update(notification: Record<string, unknown>) {
    for (const event of translator.notification(
      'session/update',
      { sessionId, update: notification },
      10
    )) {
      if ('item' in event && 'body' in event && event.body.kind === 'tool-call') {
        messages.push({
          id: event.item,
          role: 'assistant',
          source: 'transcript',
          timestamp: 10,
          blocks: [structuredAgentSessionToolCallBlock(event.body, event.item)]
        })
      }
    }
    return nativeChatDockedTaskList(messages)
  }
  return { messages, update }
}

it('reads update_steps tool calls into the task dock', () => {
  const { update } = planTranscript()
  expect(
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 'steps',
      name: 'update_steps',
      title: 'Update steps',
      status: 'completed',
      rawInput: { steps: [{ title: 'Review', status: 'in_progress' }] }
    })?.tasks
  ).toEqual([{ content: 'Review', status: 'in_progress' }])
})

it.each(['plan', 'plan_update'])('gives successive %s snapshots distinct journal items', (kind) => {
  const { update, messages } = planTranscript()
  for (const status of ['pending', 'completed']) {
    const entries = [{ content: 'Review', priority: 'medium', status }]
    const fields = kind === 'plan' ? { entries } : { plan: { type: 'items', planId: 'A', entries } }
    expect(update({ sessionUpdate: kind, ...fields })?.tasks).toEqual([
      { content: 'Review', status }
    ])
  }
  expect(new Set(messages.map(({ id }) => id)).size).toBe(2)
})

it.each([
  ['A', 'B'],
  ['B', 'A']
])('keeps the remaining plan after removing %s', (removed, remaining) => {
  const { update } = planTranscript()
  for (const planId of ['A', 'B']) {
    update({
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId,
        entries: [{ content: planId, priority: 'medium', status: 'pending' }]
      }
    })
  }
  expect(update({ sessionUpdate: 'plan_removed', planId: removed })?.tasks).toEqual([
    { content: remaining, status: 'pending' }
  ])
  expect(update({ sessionUpdate: 'plan_removed', planId: remaining })).toBeNull()
})
