import { describe, expect, it } from 'vitest'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'
import { mergeNativeChatMessages } from '../../../shared/native-chat/transcript/streaming/native-chat-merge'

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
