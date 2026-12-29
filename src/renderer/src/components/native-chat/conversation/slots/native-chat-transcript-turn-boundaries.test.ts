import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { AGENT_SESSION_REPLY_BOUNDARY_FRAME } from '#shared/agent-session/journal/agent-session-reply-boundary'
import { buildNativeChatTranscriptSlots } from './native-chat-transcript-slots'

function row(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return { id, role, timestamp: 100, source: 'transcript', blocks: [{ type: 'text', text }] }
}

describe('native chat transcript turn boundaries', () => {
  it('keeps a provider-opened boundary and a persistent in-turn wake on separate answers', () => {
    const slots = buildNativeChatTranscriptSlots({
      messages: [
        { ...row('opener', 'user', 'Earlier prompt'), mergedInto: 'first' },
        row('first', 'assistant', 'Visible reply'),
        row('answer', 'assistant', 'First answer'),
        {
          ...row('wake', 'system', 'orca · reply-boundary'),
          blocks: [
            {
              type: 'text',
              text: 'orca · reply-boundary',
              providerFrame: {
                ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
                payload: { head: '', byteLength: 0, digest: '', truncated: false }
              }
            }
          ]
        },
        row('resumed', 'assistant', 'Resumed answer')
      ],
      turnKeys: ['opener', 'opener', 'provider-turn', 'provider-turn', 'provider-turn'],
      liveTurnKey: 'provider-turn',
      receipts: new Map(),
      turnStatuses: {
        active: { startedAt: 100, thinking: false, workedSeconds: null },
        completedByTurn: {}
      },
      turnDiffs: new Map(),
      expandedTurnKeys: new Set(),
      isWorking: true,
      lifecycleWorking: false
    })
    const messages = slots.filter((slot) => slot.kind === 'message')
    expect(messages).toHaveLength(3)
    expect(messages.map((slot) => slot.turnBoundary?.kind ?? null)).toEqual(['user', 'agent', null])
    expect(messages.map((slot) => slot.replyBoundary === true)).toEqual([false, false, true])
    expect(messages[0]?.message.id).toBe('first')
    expect(messages[1]?.turnBoundary).toMatchObject({ sourceKnown: false, startedAt: 100 })
  })
})
