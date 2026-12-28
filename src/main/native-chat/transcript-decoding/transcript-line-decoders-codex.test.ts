import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'
import { mergeNativeChatMessages } from '#shared/native-chat/transcript/streaming/native-chat-merge'
import { withoutRecordedCodexScripts } from '#shared/native-chat/tools/native-chat-codex-script-rows'
import { visibleNativeChatPendingSends } from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'

function responseItem(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: 'response_item', timestamp: '2026-01-01T00:00:00Z', payload })
}

describe('Codex standalone generated images', () => {
  const PNG = 'iVBORw0KGgo='
  const completed = (item: Record<string, unknown>) =>
    JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } })
  const decodeAll = (lines: string[]) =>
    mergeNativeChatMessages(
      [],
      lines.flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`) ?? [])
    )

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

describe('Codex legacy prompts with attached images', () => {
  const PATH = '/tmp/shot one.png'
  // Codex writes both records for one legacy prompt.
  const decodePrompt = (message: string) =>
    [
      responseItem({
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: '<image name=[Image #1]>' },
          { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' },
          { type: 'input_text', text: '</image>' },
          { type: 'input_text', text: message }
        ]
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-01-01T00:00:00Z',
        payload: { type: 'user_message', message, images: [], local_images: [PATH] }
      })
    ].flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`) ?? [])

  it.each([
    {
      message: '[Image #1] describe this',
      text: 'describe this',
      blocks: [
        { type: 'image-ref', path: PATH },
        { type: 'text', text: '[Image #1] describe this' }
      ]
    },
    {
      message: '[Image #1]',
      text: '',
      blocks: [
        { type: 'image-ref', path: PATH },
        { type: 'text', text: '[Image #1]' }
      ]
    },
    { message: '', text: '', blocks: [{ type: 'image-ref', path: PATH }] }
  ])(
    'keeps the image on one row that settles its send: "$message"',
    ({ message, text, blocks }) => {
      const decoded = decodePrompt(message)
      expect(decoded.map((row) => row.blocks)).toEqual([blocks])
      const pending = { id: 'send', text, imagePaths: [PATH], sentAt: 0, afterMessageId: null }
      expect(visibleNativeChatPendingSends([pending], decoded)).toEqual([])
    }
  )
})

describe('Codex tools run from a script', () => {
  const lines = readFileSync(
    new URL('../../codex/__fixtures__/codex-rollout-a-0.162.1.jsonl', import.meta.url),
    'utf8'
  )
    .trim()
    .split('\n')

  it('shows a recorded command once, and its script only while nothing else does', () => {
    const rows = withoutRecordedCodexScripts(
      lines.flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`) ?? [])
    )
    const tools = rows.flatMap(({ blocks }) =>
      blocks.flatMap((block) =>
        block.type === 'tool-call'
          ? [block.name]
          : block.type === 'tool-result'
            ? [block.isError ? `error: ${block.output}` : block.output.split('\n')[0]]
            : []
      )
    )
    expect(tools).toEqual([
      'shell',
      "qa a'b",
      'shell',
      'error: Exit code 7',
      'shell',
      'exec',
      'Script completed',
      'exec',
      'aborted by user after 7.1s',
      'shell',
      'error: Exit code -1'
    ])
  })
})
