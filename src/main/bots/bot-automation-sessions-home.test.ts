import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import {
  botAutomationSessions,
  type BotAutomationSessionDependencies
} from './bot-automation-sessions'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture; sessions read only the id and name
const bot = { id: 'b1', name: 'Ranger' } as Bot

describe("a run whose chat is gone, sent to the bot's Chat", () => {
  it('takes the text written for that Chat', async () => {
    const sendToChat = vi.fn<BotAutomationSessionDependencies['chats']['sendToChat']>(async () => ({
      sessionId: 'home',
      outcome: { kind: 'sent', clientMessageId: 'm1', submission: undefined },
      fingerprint: 'f'
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fallback reads only these dependencies
    const deps = {
      chats: { sendToChat, sendToSession: vi.fn() },
      chatTakingMail: async () => null
    } as unknown as BotAutomationSessionDependencies
    await botAutomationSessions(deps).sendToBotChat(
      bot,
      'thread-chat',
      'Redo.\n\n[Orca: Your final message posts as a reply in the Slack thread in #design.]',
      undefined,
      true,
      'Redo.\n\n[Orca: Your final message stays in Orca: it goes to your Chat.]'
    )
    expect(sendToChat.mock.calls[0]![1]).toBe(
      'Redo.\n\n[Orca: Your final message stays in Orca: it goes to your Chat.]'
    )
  })
})
