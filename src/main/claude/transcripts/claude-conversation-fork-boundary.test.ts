import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { claudeConversationForkBoundary } from './claude-conversation-fork-boundary'

const sessionId = 'session-1'

function row(
  uuid: string,
  parentUuid: string | null,
  type: 'user' | 'assistant',
  fields: Record<string, unknown>
): SessionStoreEntry {
  return { type, uuid, parentUuid, sessionId, isSidechain: false, ...fields }
}

function prompt(uuid: string, parentUuid: string | null, text: string): SessionStoreEntry {
  return row(uuid, parentUuid, 'user', { message: { role: 'user', content: text } })
}

function block(
  uuid: string,
  parentUuid: string,
  messageId: string,
  part: Record<string, unknown>,
  apiBlockIndex?: number
): SessionStoreEntry {
  return row(uuid, parentUuid, 'assistant', {
    message: { id: messageId, role: 'assistant', content: [part], stop_reason: 'end_turn' },
    ...(apiBlockIndex === undefined ? {} : { apiBlockIndex })
  })
}

describe('claudeConversationForkBoundary', () => {
  it('keeps a selected peer reply under an earlier opener and declines cutoffs that omit it (#78746)', () => {
    const entries: SessionStoreEntry[] = [
      prompt('u1', null, 'first'),
      block('a1', 'u1', 'msg_1', { type: 'text', text: 'reply 1' }, 0),
      row('u-peer', 'a1', 'user', {
        isMeta: true,
        origin: { kind: 'peer' },
        message: {
          role: 'user',
          content: '<cross-session-message>from peer</cross-session-message>'
        }
      }),
      block('a-peer', 'u-peer', 'msg_peer', { type: 'text', text: 'peer reply' }, 0),
      prompt('u2', 'a-peer', 'second'),
      block('a2', 'u2', 'msg_2', { type: 'text', text: 'reply 2' }, 0)
    ]

    expect(
      claudeConversationForkBoundary(entries, {
        selectedItemId: 'a-peer',
        settled: true,
        rootMessage: { sessionId, uuid: 'u1' },
        throughMessage: { sessionId, uuid: 'a-peer' }
      })
    ).toBe('a-peer')

    expect(
      claudeConversationForkBoundary(entries, {
        selectedItemId: 'a1',
        settled: true,
        rootMessage: { sessionId, uuid: 'u1' },
        throughMessage: { sessionId, uuid: 'a1' }
      })
    ).toBe('a1')

    expect(() =>
      claudeConversationForkBoundary(entries, {
        selectedItemId: 'a2',
        settled: true,
        rootMessage: { sessionId, uuid: 'u1' },
        throughMessage: { sessionId, uuid: 'a2' }
      })
    ).toThrow(/could not find the saved context/)
  })
})
