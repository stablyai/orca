import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { claudeConversationForkBoundary } from './claude-conversation-fork-boundary'

const sessionId = 'session-1'

function row(
  uuid: string,
  parentUuid: string | null,
  type: 'user' | 'assistant' | 'system',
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

    expect(
      claudeConversationForkBoundary(entries, {
        selectedItemId: 'missing-id',
        settled: true,
        rootMessage: { sessionId, uuid: 'u1' },
        throughMessage: { sessionId, uuid: 'missing-id' }
      })
    ).toBe('a-peer')
  })

  it('still requires completion evidence when a peer prompt follows an unsettled partial reply (#78746)', () => {
    const partialReply = row('a1', 'u1', 'assistant', {
      message: {
        id: 'msg_1',
        role: 'assistant',
        content: [{ type: 'text', text: 'partial' }],
        stop_reason: null
      },
      apiBlockIndex: 0
    })
    const peerPrompt = row('u-peer', 'a1', 'user', {
      isMeta: true,
      origin: { kind: 'peer' },
      message: {
        role: 'user',
        content: '<cross-session-message>from peer</cross-session-message>'
      }
    })
    const partialEntries: SessionStoreEntry[] = [
      prompt('u1', null, 'first'),
      partialReply,
      peerPrompt
    ]
    const unsettled = {
      selectedItemId: 'a1',
      settled: false,
      rootMessage: { sessionId, uuid: 'u1' },
      throughMessage: { sessionId, uuid: 'a1' }
    }

    expect(() => claudeConversationForkBoundary(partialEntries, unsettled)).toThrow(
      /hasn't finished this response yet/
    )

    const completedEntries: SessionStoreEntry[] = [
      prompt('u1', null, 'first'),
      block('a1', 'u1', 'msg_1', { type: 'text', text: 'done' }, 0),
      peerPrompt
    ]
    expect(claudeConversationForkBoundary(completedEntries, unsettled)).toBe('a1')

    const timedEntries: SessionStoreEntry[] = [
      prompt('u1', null, 'first'),
      partialReply,
      row('d1', 'a1', 'system', { subtype: 'turn_duration', durationMs: 1200 }),
      row('u-peer', 'd1', 'user', {
        isMeta: true,
        origin: { kind: 'peer' },
        message: {
          role: 'user',
          content: '<cross-session-message>from peer</cross-session-message>'
        }
      })
    ]
    expect(claudeConversationForkBoundary(timedEntries, unsettled)).toBe('a1')
  })

  it('does not advance settled opener fallback into an unanswered peer turn (#78746)', () => {
    const peerPrompt = (uuid: string, parentUuid: string, text: string): SessionStoreEntry =>
      row(uuid, parentUuid, 'user', {
        isMeta: true,
        origin: { kind: 'peer' },
        message: { role: 'user', content: `<cross-session-message>${text}</cross-session-message>` }
      })
    const fallbackCheckpoint = {
      selectedItemId: 'missing-id',
      settled: true,
      rootMessage: { sessionId, uuid: 'u1' },
      throughMessage: { sessionId, uuid: 'missing-id' }
    }
    const entries: SessionStoreEntry[] = [
      prompt('u1', null, 'first'),
      block('a1', 'u1', 'msg_1', { type: 'text', text: 'reply 1' }, 0),
      peerPrompt('peer1', 'a1', 'first peer'),
      block('a-peer', 'peer1', 'msg_peer', { type: 'text', text: 'peer reply' }, 0),
      peerPrompt('peer2', 'a-peer', 'second peer')
    ]

    expect(claudeConversationForkBoundary(entries, fallbackCheckpoint)).toBe('a-peer')

    const partialPeerEntries: SessionStoreEntry[] = [
      prompt('u1', null, 'first'),
      block('a1', 'u1', 'msg_1', { type: 'text', text: 'reply 1' }, 0),
      peerPrompt('peer1', 'a1', 'first peer'),
      row('a-peer', 'peer1', 'assistant', {
        message: {
          id: 'msg_peer',
          role: 'assistant',
          content: [{ type: 'text', text: 'partial peer reply' }],
          stop_reason: null
        },
        apiBlockIndex: 0
      }),
      peerPrompt('peer2', 'a-peer', 'second peer')
    ]

    expect(claudeConversationForkBoundary(partialPeerEntries, fallbackCheckpoint)).toBe('a1')
  })
})
