import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { textExtends } from '../../../../shared/agent-session/view/live-read/agent-session-text-append'
import { createAgentSessionDeltaCoalescer } from '../publication/subscribers/agent-session-delta-coalescer'
import { StructuredAgentSessionLiveTextRows } from './structured-agent-session-live-text-rows'

const textOf = (item: AgentJournalRenderItem): string =>
  item.body.kind === 'message' && item.body.blocks[0]?.type === 'text'
    ? item.body.blocks[0].text
    : ''

it('offers no reply too long for a viewer to hold twice, so its stream is never ended for it', () => {
  let read: ((epoch: string) => readonly AgentJournalRenderItem[]) | undefined
  const texts = new Map([
    ['short', 'a few words'],
    ['huge', 'x'.repeat(4 * 1024 * 1024)]
  ])
  const rows = new StructuredAgentSessionLiveTextRows(
    {
      bindLiveText: (source) => {
        read = source.read
        return () => {}
      }
    },
    (key, maxLength) => {
      const text = texts.get(key)
      return text !== undefined && text.length <= maxLength ? text : undefined
    },
    (_key, text) => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] })
  )
  for (const key of texts.keys()) {
    rows.committed(key)(
      {
        itemId: key,
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role: 'assistant', blocks: [] }
      },
      'e'
    )
  }
  expect(read?.('e').map((item) => item.itemId)).toEqual(['short'])
})

it('never tells a reader a truncated reply extends the text it holds', () => {
  let read: ((epoch: string) => readonly AgentJournalRenderItem[]) | undefined
  // A budget the next delta overflows, so the stream is cut and its tail becomes the marker.
  const coalescer = createAgentSessionDeltaCoalescer({
    emit: () => true,
    schedule: () => () => {},
    maxRetainedBytes: 1_002
  })
  const rows = new StructuredAgentSessionLiveTextRows(
    {
      bindLiveText: (source) => {
        read = source.read
        return () => {}
      }
    },
    coalescer.textWithin,
    (_key, text) => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }),
    coalescer.streamOf
  )
  rows.committed('reply')(
    {
      itemId: 'reply',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'assistant', blocks: [] }
    },
    'e'
  )
  coalescer.append('reply', 'x'.repeat(1_000))
  const held = read!('e')[0]!
  const heldText = textOf(held)
  coalescer.append('reply', 'yyy')
  const cut = read!('e')[0]!
  const cutText = textOf(cut)
  expect(cutText.startsWith(heldText)).toBe(false)
  expect(textExtends(cut, cutText, heldText)).toBe(false)
})

it('shows a recreated truncated reply, not the old row of the same length', () => {
  let read: ((epoch: string) => readonly AgentJournalRenderItem[]) | undefined
  const coalescer = createAgentSessionDeltaCoalescer({
    emit: () => true,
    schedule: () => () => {},
    maxRetainedBytes: 1_002
  })
  const rows = new StructuredAgentSessionLiveTextRows(
    {
      bindLiveText: (source) => {
        read = source.read
        return () => {}
      }
    },
    coalescer.textWithin,
    (_key, text) => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }),
    coalescer.streamOf
  )
  rows.committed('reply')(
    {
      itemId: 'reply',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'assistant', blocks: [] }
    },
    'e'
  )
  coalescer.append('reply', 'x'.repeat(1_003))
  const first = textOf(read!('e')[0]!)
  // The stream goes and a new one under the same key is cut to the same length.
  coalescer.forget('reply')
  coalescer.append('reply', 'z'.repeat(1_003))
  const second = textOf(read!('e')[0]!)
  expect(second.length).toBe(first.length)
  expect(second).not.toBe(first)
  expect(second.startsWith('z')).toBe(true)
})

it('hides split SGR in live replies while preserving Markdown, brackets and user input', () => {
  let read: (epoch: string) => readonly AgentJournalRenderItem[]
  const coalescer = createAgentSessionDeltaCoalescer({
    emit: () => true,
    schedule: () => () => {}
  })
  const rows = new StructuredAgentSessionLiveTextRows(
    {
      bindLiveText: (source) => {
        read = source.read
        return () => {}
      }
    },
    coalescer.textWithin,
    (key, text) => ({
      kind: 'message',
      role: key === 'user' || key === 'reasoning' ? key : 'assistant',
      blocks: [{ type: 'text', text }]
    }),
    coalescer.streamOf
  )
  for (const role of ['assistant', 'user', 'reasoning'] as const) {
    rows.committed(role)(
      {
        itemId: role,
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role, blocks: [] }
      },
      'e'
    )
  }
  const start = '正文\x1b[38;5;'
  const markdown = '**加粗** [链接](./docs) [0m (ok)'
  coalescer.append('assistant', start)
  expect(textOf(read!('e')[0]!)).toBe('正文')
  coalescer.append('assistant', `242m${markdown}\x1b[`)
  expect(textOf(read!('e')[0]!)).toBe(`正文${markdown}`)
  coalescer.append('assistant', '0m!')
  const input = `${start}242m${markdown}\x1b[0m!`
  coalescer.append('user', input)
  coalescer.append('reasoning', 'Thinking\x9b38:2::1:2:3')
  expect(textOf(read!('e')[2]!)).toBe('Thinking')
  coalescer.append('reasoning', 'm...\x9bm')
  expect(read!('e').map(textOf)).toEqual([`正文${markdown}!`, input, 'Thinking...'])
})
