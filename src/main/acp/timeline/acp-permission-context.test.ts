import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from './acp-timeline-translator'

function session(sessionId = 's') {
  const lane = new AcpTimelineTranslator({ sessionId })
  lane.openPrompt('prompt', 1)
  const options = [
    { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'no', name: 'Reject', kind: 'reject_once' }
  ]
  let id = 0
  function update(fields: object) {
    const update = { sessionUpdate: 'tool_call', toolCallId: 'call', ...fields }
    lane.notification('session/update', { sessionId, update }, 2)
  }
  function ask(fields: object = {}) {
    const toolCall = { toolCallId: 'call', ...fields }
    return lane.request('session/request_permission', { sessionId, toolCall, options }, ++id)
      .presentation?.body
  }
  return { lane, update, ask }
}

it('joins an ID-only permission to the announced call', () => {
  const { update, ask } = session()
  update({ title: 'Bash', rawInput: { command: 'git status' } })
  expect(ask()).toMatchObject({
    title: 'Bash',
    toolName: 'Bash',
    detail: '{\n  "command": "git status"\n}'
  })
})

it('shows inline arguments, text and locations without a prior call', () => {
  const { ask } = session()
  const body = ask({
    name: 'Read',
    rawInput: { path: 'a.ts' },
    content: [{ type: 'content', content: { type: 'text', text: 'Inspect imports' } }],
    locations: [{ path: 'a.ts', line: 3 }]
  })
  expect(body).toMatchObject({
    title: 'Read',
    toolName: 'Read',
    detail: '{\n  "path": "a.ts"\n}\nInspect imports\na.ts:3'
  })
})

it('keeps partial updates but prefers non-empty permission fields', () => {
  const { update, ask } = session()
  update({ title: 'Old', rawInput: 'old' })
  update({ sessionUpdate: 'tool_call_update', name: 'Edit', locations: [{ path: 'a.ts' }] })
  expect(ask({ rawInput: {} })).toMatchObject({ title: 'Old', detail: 'old\na.ts' })
  expect(ask({ title: 'Replace', name: ' ', rawInput: 'new', locations: [] })).toMatchObject({
    title: 'Replace',
    toolName: 'Edit',
    detail: 'new\na.ts'
  })
})

it('isolates identical call IDs across sessions, turn end and disposal', () => {
  const a = session('a')
  const b = session('b')
  const fallback = { title: 'Permission requested', detail: null }
  a.update({ title: 'A', rawInput: 'a-only' })
  expect(b.ask()).toMatchObject(fallback)
  b.update({ title: '', kind: 'execute', rawInput: 'b-only' })
  expect(a.ask()).toMatchObject({ title: 'A', detail: 'a-only' })
  a.lane.promptResult('prompt', { stopReason: 'end_turn' }, 3)
  expect(a.ask()).toMatchObject(fallback)
  expect(b.ask()).toMatchObject({ title: 'execute', detail: 'b-only' })
  b.lane.dispose()
  expect(b.ask()).toMatchObject(fallback)
})
