import { expect, it } from 'vitest'
import { PiRpcContextUsage } from './rpc-context-usage'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { PiRpcMessages } from './rpc-messages'

it('closes more than 128 concurrent text blocks without dropping early late text', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  messages.message({ type: 'message_start' }, 1)
  for (let index = 0; index < 160; index += 1) {
    expect(
      messages.message(
        {
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', contentIndex: index, delta: 'A' }
        },
        2
      ).events
    ).toEqual([
      {
        type: 'text.delta',
        item: { id: `message:g:1:${index}:assistant` },
        channel: 'assistant',
        text: 'A'
      }
    ])
  }
  expect(
    messages.message(
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'B' }
      },
      3
    ).events
  ).toEqual([
    { type: 'text.delta', item: { id: 'message:g:1:0:assistant' }, channel: 'assistant', text: 'B' }
  ])
  const closed = messages.message(
    { type: 'message_end', message: { role: 'assistant', content: [] } },
    4
  ).events
  expect(closed).toHaveLength(160)
  expect(closed[0]).toEqual({ type: 'text.close', item: { id: 'message:g:1:0:assistant' } })
})

it('closes completed Pi edit and write calls as file diffs', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  const patch = '--- src/a.ts\n+++ src/a.ts\n@@ -2,1 +2,1 @@\n-a\n+b\n'
  messages.tool({
    type: 'tool_execution_start',
    toolCallId: 'e',
    toolName: 'edit',
    args: { path: 'src/a.ts', edits: [{ oldText: 'a', newText: 'b' }] }
  })
  expect(
    messages.tool({
      type: 'tool_execution_end',
      toolCallId: 'e',
      toolName: 'edit',
      result: { content: [{ type: 'text', text: 'Edited' }], details: { diff: '', patch } }
    })[0]
  ).toMatchObject({
    type: 'item.close',
    item: 'tool:e',
    body: { kind: 'diff', path: 'src/a.ts', patch: { head: patch, truncated: false } }
  })

  messages.tool({
    type: 'tool_execution_start',
    toolCallId: 'w',
    toolName: 'write',
    args: { path: 'src/b.ts', content: 'one\ntwo' }
  })
  expect(
    messages.tool({
      type: 'tool_execution_end',
      toolCallId: 'w',
      toolName: 'write',
      result: { content: [{ type: 'text', text: 'Wrote' }] }
    })[0]
  ).toMatchObject({
    body: {
      kind: 'diff',
      path: 'src/b.ts',
      patch: {
        head: '--- src/b.ts\n+++ src/b.ts\n@@ -0,0 +1,2 @@\n+one\n+two\n\\ No newline at end of file\n'
      }
    }
  })

  messages.tool({
    type: 'tool_execution_start',
    toolCallId: 'f',
    toolName: 'write',
    args: { path: 'src/c.ts', content: 'x' }
  })
  expect(
    messages.tool({
      type: 'tool_execution_end',
      toolCallId: 'f',
      toolName: 'write',
      isError: true,
      result: { content: [{ type: 'text', text: 'EACCES' }] }
    })[0]
  ).toMatchObject({ body: { kind: 'tool-call', name: 'write', state: 'failed' } })

  const writeClose = (id: string, content: string): ProviderTimelineEvent | undefined => {
    messages.tool({
      type: 'tool_execution_start',
      toolCallId: id,
      toolName: 'write',
      args: { path: `src/${id}.ts`, content }
    })
    return messages.tool({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: 'write',
      result: { content: [{ type: 'text', text: 'Wrote' }] }
    })[0]
  }
  expect(writeClose('lines-at-cap', 'a\n'.repeat(16 * 1024))).toMatchObject({
    body: { kind: 'diff', path: 'src/lines-at-cap.ts' }
  })
  expect(writeClose('lines-over-cap', 'a\n'.repeat(16 * 1024 + 1))).toMatchObject({
    body: { kind: 'tool-call', name: 'write', state: 'completed' }
  })
  expect(writeClose('chars-at-cap', 'a'.repeat(64 * 1024))).toMatchObject({
    body: { kind: 'diff', path: 'src/chars-at-cap.ts' }
  })
  expect(writeClose('chars-over-cap', 'a'.repeat(64 * 1024 + 1))).toMatchObject({
    body: { kind: 'tool-call', name: 'write', state: 'completed' }
  })
})

it('keeps the tool row for a Pi edit result without details.patch', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  messages.tool({
    type: 'tool_execution_start',
    toolCallId: 'e',
    toolName: 'edit',
    args: { path: 'src/a.ts', edits: [{ oldText: 'a', newText: 'b' }] }
  })
  expect(
    messages.tool({
      type: 'tool_execution_end',
      toolCallId: 'e',
      toolName: 'edit',
      result: { content: [{ type: 'text', text: 'Edited' }] }
    })[0]
  ).toMatchObject({ body: { kind: 'tool-call', name: 'edit', state: 'completed' } })
})

it('disambiguates distinct assistant messages that share a timestamp within one turn', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  const ts = 1_791_281_821_988
  messages.message(
    { type: 'message_start', message: { role: 'assistant', content: [], timestamp: ts } },
    1
  )
  const first = messages.message(
    {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'first' }], timestamp: ts }
    },
    2
  ).events
  messages.message(
    { type: 'message_start', message: { role: 'assistant', content: [], timestamp: ts } },
    3
  )
  const second = messages.message(
    {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'second' }], timestamp: ts }
    },
    4
  ).events
  expect(first[0]).toMatchObject({ item: { id: `message:ts:${ts}:0:assistant` } })
  expect(second[0]).toMatchObject({ item: { id: `message:ts:${ts}:1:0:assistant` } })

  // Even after 256 distinct timestamps in the same turn, repeating `ts` never collides with the first row.
  for (let i = 1; i <= 260; i += 1) {
    messages.message(
      { type: 'message_start', message: { role: 'assistant', content: [], timestamp: ts + i } },
      4 + i * 2
    )
    messages.message(
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: `m${i}` }],
          timestamp: ts + i
        }
      },
      5 + i * 2
    )
  }
  messages.message(
    { type: 'message_start', message: { role: 'assistant', content: [], timestamp: ts } },
    600
  )
  const repeated = messages.message(
    {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'again' }], timestamp: ts }
    },
    601
  ).events
  expect(repeated[0]).toMatchObject({ item: { id: `message:ts:${ts}:2:0:assistant` } })
})

it('shows an extension message sent with display: true as its own system row', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  const ts = 1_791_281_821_988
  const custom = (content: unknown, display: boolean): Record<string, unknown> => ({
    role: 'custom',
    customType: 'hello-msg',
    content,
    display,
    timestamp: ts
  })
  const send = (message: Record<string, unknown>): ProviderTimelineEvent[] => [
    ...messages.message({ type: 'message_start', message }, 1).events,
    ...messages.message({ type: 'message_end', message }, 2).events
  ]

  expect(send(custom('hidden state', false))).toEqual([])
  expect(send(custom('hello from an extension', true))).toEqual([
    {
      type: 'item.close',
      item: `custom:ts:${ts}`,
      body: {
        kind: 'message',
        role: 'system',
        blocks: [{ type: 'text', text: 'hello from an extension' }]
      }
    }
  ])
  expect(send(custom([{ type: 'text', text: 'second' }], true))).toMatchObject([
    { item: `custom:ts:${ts}:1`, body: { blocks: [{ type: 'text', text: 'second' }] } }
  ])
  // The reply a triggerTurn message starts in the same millisecond keeps the ID a replay without it gives.
  const reply = { role: 'assistant', content: [{ type: 'text', text: 'hi' }], timestamp: ts }
  expect(send(reply).at(-1)).toMatchObject({ item: { id: `message:ts:${ts}:0:assistant` } })
})
