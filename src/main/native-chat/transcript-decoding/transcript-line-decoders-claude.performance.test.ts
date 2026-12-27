// Perf contract: decodeClaudeChatTranscriptLine parses each JSONL line once across 300 / 3,000 /
// 30,000 mixed lines including task-looking text and mixed task/tool-result rows (#69524).

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeClaudeChatTranscriptLine } from './transcript-line-decoders-claude'
import { isNativeChatProviderTurnStart } from '../../../shared/native-chat/transcript/turns/native-chat-provider-turn-start'

const TS = '2026-12-27T10:00:00.000Z'

function makeMixedLines(count: number): string[] {
  const templates = [
    (i: number) =>
      JSON.stringify({
        type: 'user',
        uuid: `u-text-${i}`,
        timestamp: TS,
        origin: { kind: 'human' },
        turnOrigin: 'human',
        message: { role: 'user', content: 'Please check <task-notification> behavior' }
      }),
    (i: number) =>
      JSON.stringify({
        type: 'user',
        uuid: `u-mixed-${i}`,
        timestamp: TS,
        origin: { kind: 'task-notification' },
        turnOrigin: 'task_notification',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: '<task-notification>done</task-notification>' },
            { type: 'tool_result', tool_use_id: `toolu_${i}`, content: 'ok' }
          ]
        }
      }),
    (i: number) =>
      JSON.stringify({
        type: 'user',
        uuid: `u-peer-${i}`,
        timestamp: TS,
        isMeta: true,
        origin: { kind: 'peer' },
        turnOrigin: 'peer',
        message: { role: 'user', content: '<cross-session-message>ping</cross-session-message>' }
      }),
    (i: number) =>
      JSON.stringify({
        type: 'user',
        uuid: `u-sys-${i}`,
        timestamp: TS,
        isMeta: true,
        turnOrigin: 'system',
        message: { role: 'user', content: '[Cross-session delivery notice] delivered' }
      }),
    (i: number) =>
      JSON.stringify({
        type: 'user',
        uuid: `u-task-${i}`,
        timestamp: TS,
        origin: { kind: 'task-notification' },
        turnOrigin: 'task_notification',
        message: { role: 'user', content: '<task-notification>wake</task-notification>' }
      }),
    (i: number) =>
      JSON.stringify({
        type: 'assistant',
        uuid: `a-${i}`,
        timestamp: TS,
        message: { id: `msg-${i}`, role: 'assistant', content: [{ type: 'text', text: 'ok' }] }
      })
  ]
  return Array.from({ length: count }, (_, i) => templates[i % templates.length]!(i))
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([300, 3_000, 30_000])('parses once per line for %i mixed transcript lines', (lineCount) => {
  const lines = makeMixedLines(lineCount)
  const parseSpy = vi.spyOn(JSON, 'parse')
  let markers = 0
  let tools = 0
  let users = 0
  let assistants = 0
  for (let i = 0; i < lines.length; i++) {
    const row = decodeClaudeChatTranscriptLine(lines[i]!, `fb-${i}`)
    if (row && isNativeChatProviderTurnStart(row)) {
      markers++
    } else if (row?.role === 'tool') {
      tools++
    } else if (row?.role === 'user') {
      users++
    } else if (row?.role === 'assistant') {
      assistants++
    }
  }
  expect(parseSpy.mock.calls.length).toBe(lineCount)
  expect({ markers, tools, users, assistants }).toEqual({
    markers: lineCount / 2,
    tools: lineCount / 6,
    users: lineCount / 6,
    assistants: lineCount / 6
  })
})
