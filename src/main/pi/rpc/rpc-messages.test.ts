import { expect, it } from 'vitest'
import { PiRpcContextUsage } from './rpc-context-usage'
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
