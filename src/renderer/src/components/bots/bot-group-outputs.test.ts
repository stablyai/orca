import { describe, expect, it } from 'vitest'
import { routeNativeChatHref } from '../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { collectBotGroupOutputs } from './bot-group-outputs'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'

function message(
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  timestamp: number | null
): NativeChatMessage {
  return { id, role, blocks: [{ type: 'text', text }], timestamp, source: 'transcript' }
}

const turns = new Map([
  [
    'design',
    { turn: { botId: 'designer', botName: 'Design', sessionId: 's-design' }, createdAt: 20 }
  ],
  [
    'review',
    { turn: { botId: 'reviewer', botName: 'Review', sessionId: 's-review' }, createdAt: 10 }
  ],
  [
    'repost',
    { turn: { botId: 'designer', botName: 'Design', sessionId: 's-design' }, createdAt: 30 }
  ]
])

describe('bot group outputs', () => {
  it('shows assistant files from room turns, newest first and deduplicated by publishing bot', () => {
    const rows = new BotGroupTranscriptRows()
    rows.set('room', [message('owner', 'user', '[Private](draft.pdf)', 90)])
    rows.set('different-room', [message('unrelated', 'assistant', '[Private](other.pdf)', 80)])
    rows.set('design', [
      message('prompt', 'user', '[Private](input.pdf)', 50),
      message(
        'first',
        'assistant',
        'See `design/report.png` and [web](https://example.com/other.png).',
        21
      )
    ])
    rows.set('review', [
      message('second', 'assistant', '[Test cases](QA%20cases.md) and [Archive](files.zip)', 12)
    ])
    rows.set('repost', [
      {
        ...message('third', 'assistant', '![](//example.com/image.png)', null),
        blocks: [
          { type: 'text', text: '![](//example.com/image.png)' },
          { type: 'image-ref', path: 'design/report.png' }
        ]
      }
    ])

    const outputs = collectBotGroupOutputs(rows.read(), turns)
    expect(
      outputs.map(({ name, kind, botName, operationId, timestamp }) => [
        name,
        kind,
        botName,
        operationId,
        timestamp
      ])
    ).toEqual([
      ['report.png', 'image', 'Design', 'repost', 30],
      ['QA cases.md', 'document', 'Review', 'review', 12],
      ['files.zip', 'file', 'Review', 'review', 12]
    ])
    expect(routeNativeChatHref(outputs[1].href)).toMatchObject({
      kind: 'file',
      pathText: 'QA cases.md'
    })
  })

  it('discovers plain-text file paths and preserves literal filename characters', () => {
    const rows = new BotGroupTranscriptRows()
    rows.set('design', [
      {
        ...message('output', 'assistant', '', 25),
        blocks: [
          {
            type: 'text',
            text: 'Saved outputs/report.pdf. See https://example.org/web.pdf, `design#2/100%25.png`, and [build instructions](artifacts/Makefile).'
          },
          { type: 'image-ref', path: 'design#2/preview%25.png' }
        ]
      }
    ])
    expect(
      collectBotGroupOutputs(rows.read(), turns).map(({ href }) => routeNativeChatHref(href))
    ).toEqual([
      expect.objectContaining({ kind: 'file', pathText: 'outputs/report.pdf' }),
      expect.objectContaining({ kind: 'file', pathText: 'design#2/100%25.png' }),
      expect.objectContaining({ kind: 'file', pathText: 'artifacts/Makefile' }),
      expect.objectContaining({ kind: 'file', pathText: 'design#2/preview%25.png' })
    ])
  })

  it('discovers images inside links without inferring files from link labels', () => {
    const rows = new BotGroupTranscriptRows()
    rows.set('design', [
      message(
        'linked',
        'assistant',
        '[![preview](outputs/preview.png)](https://example.org) [outputs/label.pdf](https://example.org)',
        25
      )
    ])
    expect(collectBotGroupOutputs(rows.read(), turns).map(({ name }) => name)).toEqual([
      'preview.png'
    ])
  })

  it('updates the sidebar when a visible turn adds or removes outputs', () => {
    const rows = new BotGroupTranscriptRows()
    const observed: number[] = []
    const unsubscribe = rows.subscribe(() =>
      observed.push(collectBotGroupOutputs(rows.read(), turns).length)
    )
    const remove = rows.set('design', [message('first', 'assistant', '`result.md`', 22)])
    remove()
    unsubscribe()
    expect(observed).toEqual([1, 0])
  })
})
