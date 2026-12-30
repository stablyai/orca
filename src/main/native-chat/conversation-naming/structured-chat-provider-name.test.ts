import { createStructuredChatNamingHandler } from '../structured-chat-naming'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import {
  extractContentText,
  normalizeTitleText
} from '../../ai-vault/parsing/session-scanner-text-normalization'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { formatBotRulesUpdate } from '#shared/bots/turns/bot-rules-update-text'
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

it('keeps a CJK name over an English provider title, but not over a rename made in Codex', async () => {
  const chat = sideChat({ conversationName: '解释 OTP 和 FeatureId.xlsx 的 API' })

  expect(await chat.namer.setProviderName('chat-1', 'Explain OTP and FeatureId API')).toBe(false)
  expect(chat.record().conversationName).toBe('解释 OTP 和 FeatureId.xlsx 的 API')

  await chat.namer.setProviderName('chat-1', 'Login fix', { mayBeUserRename: true })
  expect(chat.record().conversationName).toBe('Login fix')
})

it('discards a clipped recent-chats title so history can use the wire prompt', () => {
  const clipped = `${recentChats.slice(0, 48)}…`
  expect(normalizeTitleText(clipped)).toBeNull()
  expect(extractContentText([{ text: recentChats }, { text: 'Fix login' }])).toBe('Fix login')
  expect(normalizeTitleText('[Orca: bug] Fix login')).toBe('[Orca: bug] Fix login')
})

it('keeps the local first-message name without sending copy text to the naming agent', async () => {
  let record: AgentSessionRecord = {
    ...agentSessionRecordFixture(),
    provider: 'antigravity',
    agentCopy: 'antigravity.gateway'
  }
  const sent: string[] = []
  const naming = createStructuredChatNamingHandler({
    getStore: () => ({
      getRecord: () => record,
      compareAndSetConversationName: async (_id, name) => {
        record = setAgentSessionRecordConversationName(record, name, 2)
        return record
      },
      setUserConversationName: async () => ({ record, applied: false, changed: false })
    }),
    getSettings: () => ({ nativeChatAutoName: true, antigravityChatNaming: true }),
    workerTaskTitle: () => null,
    readFirstPrompt: async () => 'Check the invoice',
    readJournalFirstPrompt: async () => '',
    onNamed: () => {},
    generate: async (_record, prompt) => {
      sent.push(prompt)
      return { name: 'External title' }
    },
    logger: { warn: () => {}, error: () => {} }
  })
  naming(
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      agent: record.provider,
      status: 'working',
      latestPrompt: 'Check the invoice',
      updatedAt: 1
    },
    { replay: false, firstInputSubmissionKey: 'key' }
  )
  await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
  expect(sent).toEqual([])
  expect(record.conversationName).toBe('Check the invoice')
})
