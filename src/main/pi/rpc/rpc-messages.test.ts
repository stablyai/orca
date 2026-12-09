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
      )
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
    )
  ).toEqual([
    { type: 'text.delta', item: { id: 'message:g:1:0:assistant' }, channel: 'assistant', text: 'B' }
  ])
  const closed = messages.message(
    { type: 'message_end', message: { role: 'assistant', content: [] } },
    4
  )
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
  )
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
  )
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
  )
  expect(repeated[0]).toMatchObject({ item: { id: `message:ts:${ts}:2:0:assistant` } })
})

it('shows an extension message that asked to be displayed, once its end frame lands', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  const frame = {
    role: 'custom',
    customType: 'hello-msg',
    display: true,
    content: 'hello from an extension'
  }
  expect(messages.message({ type: 'message_start', message: frame }, 1)).toEqual([])
  expect(messages.message({ type: 'message_end', message: frame }, 2)).toEqual([
    {
      type: 'item.close',
      item: 'custom:g:1',
      body: {
        kind: 'message',
        role: 'system',
        blocks: [{ type: 'text', text: 'hello from an extension' }]
      }
    }
  ])
})

it('keeps extension messages that did not ask for display out of the chat', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  for (const display of [undefined, false]) {
    const message = {
      role: 'custom',
      customType: 'hidden',
      content: 'hidden extension state',
      ...(display === undefined ? {} : { display })
    }
    expect(messages.message({ type: 'message_start', message }, 1)).toEqual([])
    expect(messages.message({ type: 'message_end', message }, 2)).toEqual([])
  }
})

it('reads only text blocks out of a displayed extension message', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  expect(
    messages.message(
      {
        type: 'message_end',
        message: {
          role: 'custom',
          display: true,
          content: [
            { type: 'text', text: 'a' },
            { type: 'thinking', thinking: 't' },
            { type: 'text', text: 'b' }
          ]
        }
      },
      1
    )
  ).toEqual([
    {
      type: 'item.close',
      item: 'custom:g:1',
      body: { kind: 'message', role: 'system', blocks: [{ type: 'text', text: 'a\nb' }] }
    }
  ])
})

it('drops a displayed extension message with no text', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  expect(
    messages.message(
      { type: 'message_end', message: { role: 'custom', display: true, content: '   \n ' } },
      1
    )
  ).toEqual([])
  expect(
    messages.message(
      {
        type: 'message_end',
        message: { role: 'custom', display: true, content: [{ type: 'thinking', thinking: 't' }] }
      },
      2
    )
  ).toEqual([])
})

it('gives each displayed extension message its own row', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  const row = (at: number) =>
    messages.message(
      { type: 'message_end', message: { role: 'custom', display: true, content: `n${at}` } },
      at
    )[0]
  expect(row(1)).toMatchObject({ item: 'custom:g:1' })
  expect(row(2)).toMatchObject({ item: 'custom:g:2' })
})

it('keeps assistant rows keyed as before after an extension message', () => {
  const messages = new PiRpcMessages('g', new PiRpcContextUsage())
  messages.message(
    { type: 'message_end', message: { role: 'custom', display: true, content: 'note' } },
    1
  )
  expect(messages.message({ type: 'message_start' }, 2)).toEqual([])
  expect(
    messages.message(
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'A' }
      },
      3
    )
  ).toEqual([
    { type: 'text.delta', item: { id: 'message:g:2:0:assistant' }, channel: 'assistant', text: 'A' }
  ])
})
