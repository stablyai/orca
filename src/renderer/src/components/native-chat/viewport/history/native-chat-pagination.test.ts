import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { prependOlderNativeChatHistoryPage } from './native-chat-pagination'

const message = (id: string, role: 'user' | 'assistant', text: string): NativeChatMessage => ({
  id,
  role,
  blocks: [{ type: 'text', text }],
  timestamp: null,
  source: 'transcript'
})

describe('prependOlderNativeChatHistoryPage', () => {
  it('keeps the assistant row when the held window starts with its completion row', () => {
    const page = [message('u-0', 'user', 'Earlier question'), message('a-1', 'assistant', 'Done')]
    const held = [
      { ...message('tc-1', 'assistant', 'Done'), taskCompleteSummary: true as const },
      message('u-1', 'user', 'Next question')
    ]
    expect(prependOlderNativeChatHistoryPage(page, held).map((entry) => entry.id)).toEqual([
      'u-0',
      'a-1',
      'u-1'
    ])
  })

  it('keeps two distinct completion rows with the same text across the seam', () => {
    const page = [{ ...message('tc-1', 'assistant', 'Done'), taskCompleteSummary: true as const }]
    const held = [{ ...message('tc-2', 'assistant', 'Done'), taskCompleteSummary: true as const }]
    expect(prependOlderNativeChatHistoryPage(page, held).map((entry) => entry.id)).toEqual([
      'tc-1',
      'tc-2'
    ])
  })

  it('keeps a distinct ordinary assistant record with the same text at the seam', () => {
    const page = [message('a-1', 'assistant', 'Done')]
    const held = [message('a-2', 'assistant', 'Done')]
    expect(prependOlderNativeChatHistoryPage(page, held).map((entry) => entry.id)).toEqual([
      'a-1',
      'a-2'
    ])
  })

  it('keeps a held assistant record carrying tool blocks even when its text matches', () => {
    const page = [message('a-1', 'assistant', 'Done')]
    const held: NativeChatMessage[] = [
      {
        id: 'a-2',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'Done' },
          { type: 'tool-call', name: 'run_terminal', input: {}, callId: 'call-1' }
        ],
        timestamp: null,
        source: 'transcript'
      }
    ]
    expect(prependOlderNativeChatHistoryPage(page, held).map((entry) => entry.id)).toEqual([
      'a-1',
      'a-2'
    ])
  })

  it('keeps both rows when boundary texts differ or ids already match', () => {
    const page = [message('a-1', 'assistant', 'Done')]
    const held = [message('tc-1', 'assistant', 'Different'), message('u-1', 'user', 'Next')]
    expect(prependOlderNativeChatHistoryPage(page, held).map((entry) => entry.id)).toEqual([
      'a-1',
      'tc-1',
      'u-1'
    ])
    expect(
      prependOlderNativeChatHistoryPage(page, [page[0], held[1]]).map((entry) => entry.id)
    ).toEqual(['a-1', 'a-1', 'u-1'])
  })
})
