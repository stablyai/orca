import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../core'

// The caller's live side chat, as callerBotChat finds it; null from a Home Chat.
type Chat = { id: string; sessionId: string } | null
const state = vi.hoisted(
  (): {
    chat: () => Promise<Chat>
    chatReads: number
    link: Record<string, unknown> | null
  } => ({ chat: async () => null, chatReads: 0, link: null })
)

vi.mock('../../../../bots/bot-session-tabs', () => ({ botOfSession: () => ({ id: 'bot-1' }) }))
vi.mock('../../../../bots/bot-conversation-acts-for', () => ({ botHomeOfChat: () => 'owner' }))
vi.mock('../bots-chats', () => ({
  callerBotChat: () => {
    state.chatReads += 1
    return state.chat()
  }
}))
vi.mock('../../../../external-conversations/external-conversation-chat', () => ({
  runtimeChatHost: () => ({})
}))
vi.mock('../../../automation-saved-card', () => ({ recordAutomationSavedCard: () => {} }))

const { AUTOMATION_METHODS } = await import('./automations')
const createMethod = AUTOMATION_METHODS.find((method) => method.name === 'automation.create')!

const THREAD_CHAT: Chat = { id: 'chat-1', sessionId: 'chat-1' }
const CHANNEL_THREAD = {
  source: 'slack',
  externalId: 'T0123:C0123ABCD:1700000000.000100:UBOT',
  place: '#orca'
}
// A DM with its own chat; an older Orca wrote no opener for it.
const LEGACY_DM = { source: 'slack', externalId: 'T0123:D0123ABCD:D0123ABCD:UBOT' }
const TO_CHANNEL = { botId: 'bot-1', runsIn: 'new', resultsTo: { channel: 'C9' } }

let save: ReturnType<typeof vi.fn>

function context(): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation.create reads only these runtime fields.
  return {
    runtime: {
      bots: {},
      lookAround: { botOfLook: () => null },
      getExternalConversationSeam: () => ({
        conversationTurn: () => true,
        linkForSession: () => state.link ?? undefined
      }),
      createAutomation: save
    }
  } as unknown as RpcContext
}

/** The real handler, as a bot chat's CLI calls it for a wait. */
async function create(
  bot: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const params = { once: { by: 1 }, bot, callerSessionId: 'chat-1', ...extra }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parsed params are what the CLI sends.
  return (await createMethod.handler(params as never, context())) as Record<string, unknown>
}

beforeEach(() => {
  state.chat = async () => THREAD_CHAT
  state.chatReads = 0
  state.link = CHANNEL_THREAD
  save = vi.fn(async (input: Record<string, unknown>) => ({ id: 'a1', ...input }))
})

describe('automation.create: the caller thread a wait posts beside', () => {
  it('names a Slack channel thread, never a DM whose link has no opener, and saves the target unchanged', async () => {
    const inThread = await create(TO_CHANNEL)
    expect(inThread.callerSlackThread).toEqual({ place: '#orca' })
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ bot: TO_CHANNEL }))
    state.link = LEGACY_DM
    const inDm = await create(TO_CHANNEL)
    expect(inDm).not.toHaveProperty('callerSlackThread')
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ bot: TO_CHANNEL }))
  })

  it("reads the caller's chats once when default resolution keeps a Home Chat target", async () => {
    state.chat = async () => null
    const fromHome = { botId: 'bot-1', runsIn: 'chat', resultsTo: { channel: 'C9' } }
    const result = await create(fromHome, { runsInDefault: true })
    expect(state.chatReads).toBe(1)
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ bot: fromHome }))
    expect(result).not.toHaveProperty('callerSlackThread')
  })

  it('reads once and gives no hint for a --runs-in chat wait, which answers in the thread', async () => {
    const inChat = { botId: 'bot-1', runsIn: 'chat', resultsTo: { channel: 'C9' } }
    const result = await create(inChat)
    expect(state.chatReads).toBe(1)
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        bot: expect.objectContaining({ chat: expect.objectContaining({ toConversation: true }) })
      })
    )
    expect(result).not.toHaveProperty('callerSlackThread')
  })

  it('saves while the read is pending, and saves without a hint when it fails', async () => {
    let answer: (chat: Chat) => void = () => {}
    state.chat = () => new Promise((resolve) => (answer = resolve))
    const pending = create(TO_CHANNEL)
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    answer(THREAD_CHAT)
    expect((await pending).callerSlackThread).toEqual({ place: '#orca' })

    state.chat = async () => {
      throw new Error('chats unreadable')
    }
    const failed = await create(TO_CHANNEL)
    expect(save).toHaveBeenCalledTimes(2)
    expect(failed).not.toHaveProperty('callerSlackThread')
  })

  it('drops the hint when the saved wait no longer posts only to a channel', async () => {
    save = vi.fn(async (input: Record<string, unknown>) => ({
      id: 'a1',
      ...input,
      bot: { ...TO_CHANNEL, resultsTo: 'chat' }
    }))
    const result = await create(TO_CHANNEL)
    expect(result).not.toHaveProperty('callerSlackThread')
  })
})
