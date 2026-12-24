import { describe, expect, it } from 'vitest'
import { buildEditCards } from '../../../shared/native-chat/tools/native-chat-edit-cards'
import {
  decodeCodexTranscriptLine,
  isCodexVisibleHistoryRecord
} from './transcript-line-decoders-codex'
import { mergeNativeChatMessages } from '../../../shared/native-chat/transcript/streaming/native-chat-merge'

const PATCH = `apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch\nEOF`

it('leaves response records with non-string types visible without coercing them', () => {
  expect(
    isCodexVisibleHistoryRecord(
      { type: 'response_item', payload: { type: { toString: null } } },
      true
    )
  ).toBe(true)
})

function responseItem(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: 'response_item', timestamp: '2026-01-01T00:00:00Z', payload })
}

function decodeToolPair(name: string, input: Record<string, unknown>, output: string) {
  const blocks = [
    responseItem({
      type: 'function_call',
      name,
      call_id: 'call-1',
      arguments: JSON.stringify(input)
    }),
    responseItem({ type: 'function_call_output', call_id: 'call-1', output })
  ].flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`)?.blocks ?? [])
  const result = blocks.find((block) => block.type === 'tool-result')
  return { blocks, result }
}

describe('Codex rollout command results', () => {
  it.each([
    [
      'exec_command',
      { cmd: PATCH },
      'Wall time: 0.0000 seconds\nOutput:\nExit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nM a.txt\n'
    ],
    [
      'shell_command',
      { command: PATCH },
      'Exit code: 0\nWall time: 0.1 seconds\nOutput:\nSuccess. Updated the following files:\nM a.txt\n'
    ]
  ])('shows a diff card for a successful %s apply_patch', (name, input, output) => {
    const { blocks, result } = decodeToolPair(name, input, output)
    const cards = buildEditCards(blocks)

    expect(result).toMatchObject({ type: 'tool-result', output })
    expect([...cards.editCards.values()][0]?.files[0]?.path).toBe('a.txt')
    expect(result && cards.consumedResults.has(result)).toBe(true)
  })

  it.each([
    ['exec_command', { cmd: PATCH }, 'patch rejected by user'],
    ['exec_command', { cmd: PATCH }, 'patch rejected: writing outside of the project'],
    ['exec_command', { cmd: PATCH }, 'execution error: Io(PermissionDenied)'],
    ['exec_command', { cmd: PATCH }, 'Wall time: 0.1 seconds\naborted by user'],
    ['shell_command', { command: PATCH }, 'patch rejected by user'],
    [
      'exec_command',
      { cmd: PATCH },
      'apply_patch verification failed: Failed to find expected lines in a.txt:\nold'
    ],
    [
      'exec_command',
      { cmd: PATCH },
      'Exit code: 1\nWall time: 0 seconds\nOutput:\nFailed to find expected lines in a.txt\n'
    ],
    [
      'exec_command',
      { cmd: `printf x | ${PATCH}` },
      'Chunk ID: 1\nWall time: 0.0100 seconds\nProcess exited with code 1\nOutput:\nFailed\n'
    ],
    [
      'shell_command',
      { command: PATCH },
      'Exit code: 1\nWall time: 0.1 seconds\nOutput:\nFailed to find expected lines in a.txt\n'
    ]
  ])('keeps a %s apply_patch that did not land as a plain row', (name, input, output) => {
    const { blocks, result } = decodeToolPair(name, input, output)
    const cards = buildEditCards(blocks)

    expect(result).toMatchObject({ type: 'tool-result', output })
    expect(cards.editCards.size).toBe(0)
    expect(cards.consumedResults.size).toBe(0)
  })
})

describe('Codex standalone generated images', () => {
  const PNG = 'iVBORw0KGgo='
  const completed = (item: Record<string, unknown>) =>
    JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } })
  const decodeAll = (lines: string[]) =>
    mergeNativeChatMessages(
      [],
      lines.flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`) ?? [])
    )

  it.each([
    [
      'response call',
      responseItem({ type: 'image_generation_call', id: 'ig_1', status: 'completed', result: PNG })
    ],
    [
      'completed item',
      completed({
        type: 'ImageGeneration',
        id: 'ig_1',
        status: 'completed',
        result: PNG,
        saved_path: '/tmp/a.png'
      })
    ],
    [
      'extension item',
      completed({
        type: 'Extension',
        kind: 'image_gen.generation',
        id: 'ig_1',
        status: 'completed',
        result: PNG,
        savedPath: '/tmp/a.png'
      })
    ]
  ])('shows a %s once beside the reply, preferring the saved file', (_label, line) => {
    const messages = decodeAll([
      line,
      line,
      JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'Done' } })
    ])
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({
      id: 'ig_1',
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'Generated image', presentation: 'generated-image' },
        line.includes('a.png')
          ? { type: 'image-ref', path: '/tmp/a.png' }
          : { type: 'image-ref', url: `data:image/png;base64,${PNG}` }
      ]
    })
  })

  it('decodes one row per generation in a paginated rollout, even within one page', () => {
    const paginated = [
      responseItem({ type: 'image_generation_call', id: 'ig_2', status: 'completed', result: PNG }),
      completed({ type: 'ImageGeneration', id: 'ig_2', status: 'completed', result: PNG })
    ].map((line, ordinal) => JSON.stringify({ ordinal, ...JSON.parse(line) }))
    const decoded = paginated.flatMap(
      (line, index) => decodeCodexTranscriptLine(line, `l${index}`) ?? []
    )
    expect(decoded.map((message) => message.id)).toEqual(['ig_2'])
  })

  it('labels an unfinished generation as generating', () => {
    const line = responseItem({
      type: 'image_generation_call',
      id: 'g',
      status: 'in_progress',
      result: ''
    })
    expect(decodeCodexTranscriptLine(line, 'x')?.blocks).toEqual([
      { type: 'text', text: 'Generating image…', presentation: 'image-operation' }
    ])
  })

  it('fails closed on oversized or corrupt image data', () => {
    const [oversized, corrupt] = decodeAll([
      responseItem({
        type: 'image_generation_call',
        id: 'big',
        status: 'completed',
        result: 'A'.repeat(9000)
      }),
      responseItem({ type: 'image_generation_call', id: 'bad', status: 'completed', result: '%%%' })
    ])
    for (const message of [oversized, corrupt]) {
      expect(message?.blocks).toEqual([
        {
          type: 'text',
          text: 'Image generated: preview unavailable',
          presentation: 'image-operation'
        }
      ])
    }
    for (const item of [
      { type: 'Extension', kind: 'clock.sleep', id: 's', status: 'completed' },
      { type: 'ImageGeneration', id: 'g', result: PNG }
    ]) {
      expect(decodeCodexTranscriptLine(completed(item), 'x')).toBeNull()
    }
  })
})

it('keeps the first indent of saved Codex text and reasoning blocks while dropping edge blank lines', () => {
  const lines = [
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'user_message', message: '\n\n  const x = 1\n' }
    }),
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'agent_message', message: '\r\r    return x\r' }
    }),
    responseItem({
      type: 'reasoning',
      summary: [{ type: 'summary_text', text: '\n  checked\n' }]
    }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'AgentMessage',
          id: 'm1',
          content: [{ type: 'output_text', text: '\n    indented()\n' }]
        }
      }
    })
  ]

  expect(
    lines.map((line, index) => decodeCodexTranscriptLine(line, `line-${index}`))
  ).toMatchObject([
    { role: 'user', blocks: [{ type: 'text', text: '  const x = 1' }] },
    { role: 'assistant', blocks: [{ type: 'text', text: '    return x' }] },
    { role: 'reasoning', blocks: [{ type: 'text', text: '  checked' }] },
    { role: 'assistant', blocks: [{ type: 'text', text: '    indented()' }] }
  ])
})
