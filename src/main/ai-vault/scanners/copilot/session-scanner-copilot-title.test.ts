import { expect, it } from 'vitest'
import { createCopilotSessionResumeState } from './session-scanner-copilot-parser'
import { createCursorSessionResumeState } from '../cursor/session-scanner-cursor-parser'

it('skips synthetic Copilot memory and autopilot user messages when deriving title and message count', async () => {
  const state = createCopilotSessionResumeState({
    path: '/tmp/copilot-session/events.jsonl',
    mtimeMs: 1784109600000,
    modifiedAt: '2026-11-27T21:36:44.000Z'
  })
  state.consumeLine(
    JSON.stringify({
      type: 'user.message',
      data: {
        content: '',
        source: 'memory',
        transformedContent:
          '<memories>\nNo applicable memories for the current context.\n</memories>'
      }
    })
  )
  state.consumeLine(
    JSON.stringify({
      type: 'user.message',
      data: {
        content: '',
        source: 'autopilot',
        transformedContent:
          '<current_datetime>2026-11-27T13:36:44-08:00</current_datetime>\n\n<tools_changed_notice>\nModel switched.\n</tools_changed_notice>\n\nYou have not yet marked the task as complete.'
      }
    })
  )
  state.consumeLine(
    JSON.stringify({
      type: 'user.message',
      data: {
        content: 'Fix homepage 500 error',
        transformedContent:
          '<current_datetime>2026-11-27T13:36:45-08:00</current_datetime>\n\nFix homepage 500 error'
      }
    })
  )

  const session = await state.finalize('darwin')
  expect(session?.title).toBe('Fix homepage 500 error')
  expect(session?.messageCount).toBe(1)
})

it('skips Copilot subagent messages when deriving title, message count, and previews', async () => {
  const state = createCopilotSessionResumeState({
    path: '/tmp/copilot-subagent-session/events.jsonl',
    mtimeMs: 1784109600000,
    modifiedAt: '2026-11-27T21:36:44.000Z'
  })
  state.consumeLine(
    JSON.stringify({
      type: 'user.message',
      agentId: 'agent-1',
      timestamp: '2026-11-27T21:36:44.500Z',
      data: { content: 'Subagent task with agentId', source: 'agent-1' }
    })
  )
  state.consumeLine(
    JSON.stringify({
      type: 'user.message',
      timestamp: '2026-11-27T21:36:44.600Z',
      data: { content: 'Subagent task with agent source only', source: 'agent-2' }
    })
  )
  state.consumeLine(
    JSON.stringify({
      type: 'assistant.message',
      agentId: 'agent-1',
      timestamp: '2026-11-27T21:36:44.700Z',
      data: { content: 'Subagent reply with agentId', parentToolCallId: 'tc-parent' }
    })
  )
  state.consumeLine(
    JSON.stringify({
      type: 'assistant.message',
      timestamp: '2026-11-27T21:36:44.800Z',
      data: { content: 'Subagent reply with parentToolCallId only', parentToolCallId: 'tc-parent' }
    })
  )
  state.consumeLine(
    JSON.stringify({
      type: 'user.message',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Inspect package.json' }
    })
  )
  state.consumeLine(
    JSON.stringify({
      type: 'assistant.message',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: { content: 'Checking package.json now.' }
    })
  )

  const session = await state.finalize('darwin')
  expect(session?.title).toBe('Inspect package.json')
  expect(session?.messageCount).toBe(2)
  expect(session?.previewMessages).toEqual([
    { role: 'user', text: 'Inspect package.json', timestamp: '2026-11-27T21:36:45.000Z' },
    { role: 'assistant', text: 'Checking package.json now.', timestamp: '2026-11-27T21:36:46.000Z' }
  ])
})

it('unwraps Cursor timestamp and user_query envelopes without truncating ordinary angle-bracket text', async () => {
  const wrapped = createCursorSessionResumeState({
    path: '/tmp/cursor-session/transcript.jsonl',
    mtimeMs: 1784109600000,
    modifiedAt: '2026-10-06T10:00:00.000Z'
  })
  wrapped.consumeLine(
    JSON.stringify({
      role: 'user',
      message: {
        content: [
          {
            type: 'text',
            text: '<timestamp>Tuesday, Oct 6, 2026 10:00 AM</timestamp>\n<user_query>\nFix homepage 500 error\n</user_query>'
          }
        ]
      }
    })
  )
  expect((await wrapped.finalize('darwin'))?.title).toBe('Fix homepage 500 error')

  const plain = createCursorSessionResumeState({
    path: '/tmp/cursor-session-plain/transcript.jsonl',
    mtimeMs: 1784109600000,
    modifiedAt: '2026-10-06T10:00:00.000Z'
  })
  plain.consumeLine(
    JSON.stringify({
      role: 'user',
      message: {
        content: 'Why is the <timestamp> column null after the migration?'
      }
    })
  )
  expect((await plain.finalize('darwin'))?.title).toBe(
    'Why is the <timestamp> column null after the migration?'
  )
})
