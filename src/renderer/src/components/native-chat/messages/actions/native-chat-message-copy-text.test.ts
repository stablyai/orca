import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatLastResponseCopyText } from './native-chat-message-copy-text'

function messageSlot(
  id: string,
  text: string,
  overrides: Partial<NativeChatMessageSlot> & { role?: NativeChatMessage['role'] } = {}
): NativeChatMessageSlot {
  const { role = 'assistant', ...slotOverrides } = overrides
  const message: NativeChatMessage = {
    id,
    role,
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text }]
  }
  return {
    kind: 'message',
    message,
    turnKey: `turn-${id}`,
    activeTurnIsWorking: false,
    trailingRun: false,
    receipt: undefined,
    status: undefined,
    folded: false,
    drawsMessage: true,
    turnFolds: false,
    turnDiff: undefined,
    estimatedHeight: 40,
    ...slotOverrides
  }
}

describe('nativeChatLastResponseCopyText', () => {
  it('skips an active working turn and returns the earlier settled response', () => {
    const slots = [
      messageSlot('1', 'Settled answer', { endsResponse: true }),
      messageSlot('2', 'Follow-up prompt', { role: 'user', endsResponse: false }),
      messageSlot('3', 'Partial streaming reply', {
        activeTurnIsWorking: true,
        endsResponse: true
      })
    ]

    expect(nativeChatLastResponseCopyText(slots)).toBe('Settled answer')
  })

  it('selects an assistant slot with undefined endsResponse when it has words, and returns null when none match', () => {
    const slots = [
      messageSlot('1', 'Standalone reply', { turnKey: undefined, endsResponse: undefined }),
      messageSlot('2', 'Hidden reply', { drawsMessage: false, endsResponse: true }),
      messageSlot('3', 'Tool-only step', { endsResponse: false })
    ]

    expect(nativeChatLastResponseCopyText(slots)).toBe('Standalone reply')
    expect(
      nativeChatLastResponseCopyText([
        messageSlot('4', 'Only working', { activeTurnIsWorking: true, endsResponse: true })
      ])
    ).toBeNull()
  })

  it('returns null when the newest finished response has no copyable text', () => {
    const slots = [
      messageSlot('5', '', {
        endsResponse: true,
        message: {
          id: '5',
          role: 'assistant',
          source: 'transcript',
          timestamp: 1,
          blocks: [{ type: 'image-ref', path: '/tmp/out.png' }]
        }
      })
    ]

    expect(nativeChatLastResponseCopyText(slots)).toBeNull()
  })
})
