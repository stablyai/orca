// A host that can't tell which chats are a bot's own refuses: an answer of none would read as
// "none of the person's", and a client would keep a chat of theirs from going unread.
import { expect, it, vi } from 'vitest'
import { BotsDisabledError } from '../../../../shared/bots-switch'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type * as ChatTreeHost from '../../../bots/bot-chat-tree-host'
import { BOT_CHAT_TREE_METHODS } from './bots-chat-tree'

// The session records are not open yet.
vi.mock('../../../bots/bot-chat-tree-host', async (actual) => ({
  ...(await actual<typeof ChatTreeHost>()),
  runtimeBotChatTreeHost: () => ({
    bots: () => [makeTestBot()],
    sessionRecords: async () => null
  })
}))

const own = BOT_CHAT_TREE_METHODS.find((method) => method.name === 'bots.chats.own')!

function callOwn(enabled: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the bots switch before the host.
  const context = {
    runtime: {
      bots: {
        assertEnabled: () => {
          if (!enabled) {
            throw new BotsDisabledError()
          }
        }
      }
    }
  } as unknown as Parameters<typeof own.handler>[1]
  return own.handler({}, context)
}

it("refuses to list a bot's own chats while bots are off or the session records can't be read", async () => {
  await expect(callOwn(false)).rejects.toBeInstanceOf(BotsDisabledError)
  await expect(callOwn(true)).rejects.toThrow('runtime_unavailable')
})
