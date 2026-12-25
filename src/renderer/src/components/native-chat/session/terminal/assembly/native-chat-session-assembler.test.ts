import { describe, it, expect } from 'vitest'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import { assembleNativeChatSession } from './native-chat-session-assembler'

function msg(
  overrides: Partial<NativeChatMessage> & Pick<NativeChatMessage, 'id'>
): NativeChatMessage {
  return {
    role: 'assistant',
    blocks: [{ type: 'text', text: '' }],
    timestamp: 0,
    source: 'transcript',
    ...overrides
  }
}

describe('assembleNativeChatSession', () => {
  it('collapses the same turn from hook + transcript to one message, transcript wins', () => {
    const hook = msg({
      id: 'hook-1',
      source: 'hook',
      turnId: 't1',
      blocks: [{ type: 'text', text: 'partial...' }],
      timestamp: 100
    })
    const transcript = msg({
      id: 'transcript-1',
      source: 'transcript',
      turnId: 't1',
      blocks: [{ type: 'text', text: 'final answer' }],
      timestamp: 100
    })

    const session = assembleNativeChatSession({
      sources: { transcript: [transcript], hook: [hook] },
      sessionId: 's1',
      agent: 'claude'
    })

    expect(session.messages).toHaveLength(1)
    expect(session.messages[0].source).toBe('transcript')
    expect(session.messages[0].blocks).toEqual([{ type: 'text', text: 'final answer' }])
    expect(session.status).toBe('ready')
  })

  it('keeps distinct equal-timestamp image companions with their adjacent prompts', () => {
    const firstPrompt = msg({
      id: 'a-first-prompt',
      role: 'user',
      timestamp: 100,
      blocks: [{ type: 'text', text: '[Image #1] inspect the first' }]
    })
    const firstCompanion = msg({
      id: 'z-first-companion',
      role: 'user',
      timestamp: 100,
      blocks: [{ type: 'text', text: '[Image: source: /tmp/first.png]' }]
    })
    const secondPrompt = msg({
      id: 'b-second-prompt',
      role: 'user',
      timestamp: 100,
      blocks: [{ type: 'text', text: '[Image #1] inspect the second' }]
    })
    const secondCompanion = msg({
      id: 'y-second-companion',
      role: 'user',
      timestamp: 100,
      blocks: [{ type: 'text', text: '[Image: source: /tmp/second.png]' }]
    })

    const session = assembleNativeChatSession({
      sources: {
        transcript: [firstPrompt, firstCompanion, secondPrompt, secondCompanion]
      },
      sessionId: 's1',
      agent: 'claude'
    })

    expect(session.messages).toEqual([
      {
        ...firstPrompt,
        blocks: [
          { type: 'image-ref', path: '/tmp/first.png' },
          { type: 'text', text: 'inspect the first' }
        ]
      },
      {
        ...secondPrompt,
        blocks: [
          { type: 'image-ref', path: '/tmp/second.png' },
          { type: 'text', text: 'inspect the second' }
        ]
      }
    ])
  })

  it('keeps identical same-source prompts even at the SAME timestamp — #10', () => {
    const first = msg({
      id: 'u-1',
      role: 'user',
      timestamp: 100,
      blocks: [{ type: 'text', text: 'go' }]
    })
    const second = msg({
      id: 'u-2',
      role: 'user',
      timestamp: 100,
      blocks: [{ type: 'text', text: 'go' }]
    })

    const session = assembleNativeChatSession({
      sources: { transcript: [first, second] },
      sessionId: 's1',
      agent: 'claude'
    })

    // Same source, so the source-gate keeps both even though text+timestamp match.
    expect(session.messages.map((m) => m.id).sort()).toEqual(['u-1', 'u-2'])
  })
})
