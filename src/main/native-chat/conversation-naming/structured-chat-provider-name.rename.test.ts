import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  createStructuredChatProviderNamer,
  providerTitleKeepsScript
} from './structured-chat-provider-name'

const SEED = '解释 OTP 和 FeatureId.xlsx 的 API'

function namerFor(saved: Partial<AgentSessionRecord> = {}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the namer reads only these fields.
  let record = {
    sessionId: 'chat-1',
    provider: 'codex',
    location: { workspaceId: 'w', executionHostId: 'local', wslDistro: null },
    createdAt: 0,
    updatedAt: 0,
    conversationName: SEED,
    ...saved
  } as AgentSessionRecord
  const namer = createStructuredChatProviderNamer(
    {
      getStore: () => ({
        getRecord: () => record,
        compareAndSetConversationName: async (
          _id: string,
          name: string,
          expected: string | null | undefined
        ) => {
          if (expected !== undefined && (record.conversationName ?? null) !== expected) {
            return null
          }
          record = { ...record, conversationName: name }
          return record
        },
        setUserConversationName: async () => ({ record, applied: false, changed: false })
      }),
      getSettings: () => ({ nativeChatAutoName: true, antigravityChatNaming: false, sourceControlAi: {} }),
      workerTaskTitle: () => null,
      readJournalFirstPrompt: async () => '',
      readOwnTitle: async () => null,
      isBotHomeChat: () => false,
      isBotHomeName: () => false,
      isWorkerChat: () => false,
      now: () => 0
    },
    () => {},
    () => {}
  )
  return { namer, record: () => record }
}

describe('provider title scripts', () => {
  it('keeps a CJK first-message name when the provider title is English-only', () => {
    expect(providerTitleKeepsScript(SEED, 'Explain OTP and FeatureId API')).toBe(false)
    expect(providerTitleKeepsScript('ログイン画面の修正', 'Fix the login screen')).toBe(false)
    expect(providerTitleKeepsScript('로그인 화면 수정', 'Fix the login screen')).toBe(false)
  })

  it('accepts provider titles that stay in the first message script or refine Latin text', () => {
    expect(providerTitleKeepsScript(SEED, '解释 OTP 与 FeatureId 接口')).toBe(true)
    expect(providerTitleKeepsScript('Explain OTP and FeatureId.xlsx API', 'Explain OTP API')).toBe(
      true
    )
    expect(providerTitleKeepsScript(undefined, 'Login redirect loop')).toBe(true)
  })
})

describe('provider titles over a CJK first-message name', () => {
  it('keeps the CJK name against an automatic English-only title', async () => {
    const chat = namerFor()
    expect(await chat.namer.setProviderName('chat-1', 'Explain OTP and FeatureId API')).toBe(false)
    expect(chat.record().conversationName).toBe(SEED)
  })

  it('applies an explicit provider rename even when its title is English-only', async () => {
    const chat = namerFor()
    expect(
      await chat.namer.setProviderName('chat-1', 'Login fix', { explicitRename: true })
    ).toBe(true)
    expect(chat.record().conversationName).toBe('Login fix')
  })
})
