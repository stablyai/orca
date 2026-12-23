import { describe, expect, it } from 'vitest'
import type { TelegramConversationTarget } from './telegram-addressing'
import type { TelegramMessage } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { deliverTelegramAnswer, postTelegramPrompt } from './telegram-bridge-delivery'
import { TelegramStateStore } from './telegram-state-store'

type SentParams = Parameters<TelegramBotApiClient['sendMessage']>[0]

class RecordingClient extends TelegramBotApiClient {
  readonly sent: SentParams[] = []
  constructor() {
    super({ token: 'TEST_ONLY:token', apiBaseUrl: 'http://127.0.0.1:1' })
  }
  override async sendMessage(params: SentParams): Promise<TelegramMessage> {
    this.sent.push(params)
    return {
      message_id: this.sent.length,
      chat: { id: Number(params.chatId), type: 'private' },
      date: 0
    }
  }
}

class MemoryStateStore extends TelegramStateStore {
  override async addMessageToThread(): Promise<void> {}
}

const BOT = '100001001'
const cases: { name: string; target: TelegramConversationTarget; isPrivate: boolean }[] = [
  { name: 'dm', target: { telegramBotId: BOT, chatId: 500001, kind: 'dm' }, isPrivate: true },
  {
    name: 'private chat topic',
    target: { telegramBotId: BOT, chatId: 500001, kind: 'topic', threadId: 77 },
    isPrivate: true
  },
  {
    name: 'group forum topic',
    target: { telegramBotId: BOT, chatId: -100999, kind: 'topic', threadId: 200 },
    isPrivate: false
  }
]

describe('Telegram delivery privacy by chat', () => {
  it.each(cases)(
    '$name: masks Orca prompts and adds a footer only outside private chats',
    async ({ target, isPrivate }) => {
      const client = new RecordingClient()
      const stateStore = new MemoryStateStore('/nonexistent/telegram-state.json')
      await postTelegramPrompt(client, stateStore, target, 'ext', {
        kind: 'approval',
        promptId: 'p1',
        tool: 'bash',
        summary: 'SECRET_CMD',
        raisedBy: 'orca',
        options: [{ id: 'allow', label: 'Approve' }]
      })
      await deliverTelegramAnswer({
        client,
        stateStore,
        externalId: 'ext',
        target,
        markdown: 'Done.',
        botName: 'Scout'
      })

      const [prompt, answer] = client.sent
      expect(prompt?.text.includes('SECRET_CMD')).toBe(isPrivate)
      expect(prompt?.replyMarkup !== undefined).toBe(isPrivate)
      expect(answer?.text.includes('<i>Scout</i>')).toBe(!isPrivate)
    }
  )
})
