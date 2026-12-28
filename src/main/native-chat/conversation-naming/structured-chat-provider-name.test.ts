import { describe, expect, it } from 'vitest'
import { firstStructuredAgentSessionPrompt } from '#shared/agent-session/requests/structured-agent-session-first-prompt'
import {
  extractContentText,
  normalizeTitleText,
  normalizeExplicitTitleText
} from '../../ai-vault/parsing/session-scanner-text-normalization'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { formatBotRulesUpdate } from '#shared/bots/turns/bot-rules-update-text'
import { NOTHING_LIVE } from '../../bots/chats/bot-active-work'
import { botRecentChatsSection } from '../../bots/chats/bot-recent-chats'
import { setAgentSessionRecordConversationName } from '../../runtime/agent-session/records/agent-session-record-conversation-name'
import { createStructuredChatProviderNamer } from './structured-chat-provider-name'

const now = Date.UTC(2026, 11, 25)

function sideChat(saved: Partial<AgentSessionRecord> = {}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the namer reads only these fields.
  let record = {
    sessionId: 'chat-1',
    provider: 'copilot',
    location: { workspaceId: 'bot-home', executionHostId: 'local', wslDistro: null },
    updatedAt: now,
    ...saved
  } as AgentSessionRecord
  const namer = createStructuredChatProviderNamer(
    {
      getStore: () => ({
        getRecord: () => record,
        compareAndSetConversationName: async (_id, name, expected) => {
          if (expected !== undefined && (record.conversationName ?? null) !== expected) {
            return null
          }
          record = setAgentSessionRecordConversationName(record, name, now)
          return record
        },
        setUserConversationName: async () => ({ record, applied: false, changed: false })
      }),
      getSettings: () => ({ nativeChatAutoName: true }),
      workerTaskTitle: () => null,
      readJournalFirstPrompt: async () => ''
    },
    () => {},
    () => {}
  )
  return { namer, record: () => record }
}

const recentChats = botRecentChatsSection(
  'Ada',
  [
    {
      id: 'chat-0',
      title: 'Release notes',
      lastActivityAt: now - 60_000,
      lastSaid: 'Done',
      workers: [],
      self: false
    }
  ],
  now
)!.text

describe('provider titles made of Orca context', () => {
  it.each([
    ['recent chats', recentChats],
    ['rules update', formatBotRulesUpdate({ block: '## Tools', name: 'Ada' })]
  ])('never names a chat after the %s sent ahead of its first message', async (_part, context) => {
    const chat = sideChat({ conversationName: 'Fix the login page' })

    expect(await chat.namer.setProviderName('chat-1', context)).toBe(false)
    expect(chat.record().conversationName).toBe('Fix the login page')

    expect(await chat.namer.setProviderName('chat-1', 'Repair login redirects')).toBe(true)
    expect(chat.record().conversationName).toBe('Repair login redirects')
  })
})

it('seeds the chat from the user text after recent chats, even when it starts with an Orca label', () => {
  const prompt = firstStructuredAgentSessionPrompt([
    {
      itemId: 'message-1',
      revision: 1,
      sequence: 1,
      observedAt: now,
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: `${recentChats}\n\n${NOTHING_LIVE}\n\n[Orca: bug] Fix login` }
        ]
      }
    }
  ])
  expect(prompt).toBe('[Orca: bug] Fix login')
})

it('discards a clipped recent-chats title so history can use the wire prompt', () => {
  const clipped = `${recentChats.slice(0, 48)}…`
  expect(normalizeTitleText(clipped)).toBeNull()
  expect(extractContentText([{ text: recentChats }, { text: 'Fix login' }])).toBe('Fix login')
  expect(normalizeTitleText('[Orca: bug] Fix login')).toBe('[Orca: bug] Fix login')
  expect(normalizeExplicitTitleText(clipped)).toBe(clipped)
})

it('lets history fall back when the provider saved only the worker warning', () => {
  const warning = '[Orca: Worker status is unavailable. Earlier workers may still be running.]'
  expect(normalizeTitleText(warning.slice(0, 48))).toBeNull()
  expect(normalizeTitleText('[Orca: Worker status is unavailable. Earlier…')).toBeNull()
  expect(normalizeTitleText(warning)).toBeNull()
  expect(normalizeTitleText(`${warning} [Orca: your…`)).toBeNull()
  expect(normalizeTitleText('[Orca: y')).toBe('[Orca: y')
})
