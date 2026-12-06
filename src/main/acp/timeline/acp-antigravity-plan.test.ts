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
  let lastEvents: ReturnType<AcpTimelineTranslator['notification']> = []
  function update(notification: Record<string, unknown>) {
    lastEvents = translator.notification('session/update', { sessionId, update: notification }, 10)
    for (const event of lastEvents) {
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
  return {
    translator,
    messages,
    update,
    events: () => lastEvents
  }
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

it.each([
  ['file', { type: 'file', planId: 'A', uri: 'file:///plan.md' }],
  ['markdown', { type: 'markdown', planId: 'A', content: '# Plan' }]
])(
  'clears an items plan when replaced by a %s plan across turn boundaries',
  (_kind, replacement) => {
    const { translator, update, events } = planTranscript()
    expect(
      update({
        sessionUpdate: 'plan_update',
        plan: {
          type: 'items',
          planId: 'A',
          entries: [{ content: 'Review', priority: 'medium', status: 'pending' }]
        }
      })?.tasks
    ).toEqual([{ content: 'Review', status: 'pending' }])

    translator.promptResult('send-1', { stopReason: 'end_turn' }, 15)
    translator.openPrompt('send-2', 20)
    expect(update({ sessionUpdate: 'plan_update', plan: replacement })).toBeNull()
    expect(events().map((event) => event.type)).toEqual(['item.update', 'provider.frame'])
  }
)

it('clears an items plan replaced by markdown even after 256+ other named plans', () => {
  const { messages, update } = planTranscript()
  update({
    sessionUpdate: 'plan_update',
    plan: {
      type: 'items',
      planId: 'A',
      entries: [{ content: 'Old A', priority: 'medium', status: 'pending' }]
    }
  })
  for (let i = 0; i < 260; i++) {
    update({
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: `other-${i}`,
        entries: [{ content: `Other ${i}`, priority: 'medium', status: 'pending' }]
      }
    })
  }
  update({
    sessionUpdate: 'plan_update',
    plan: { type: 'markdown', planId: 'A', content: '# Replaced A' }
  })
  for (let i = 259; i >= 0; i--) {
    update({ sessionUpdate: 'plan_removed', planId: `other-${i}` })
  }
  expect(nativeChatDockedTaskList(messages)).toBeNull()
})
