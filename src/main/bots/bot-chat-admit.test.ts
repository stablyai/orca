import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import {
  BotSuggestionAct,
  BotSuggestionStart
} from '../../shared/rpc-contract/bots-look-around-params'
import { getCompiledSchema } from '../schema-validation/zod-schema-compilation'
import { readTestJournalItems } from '../native-chat/agent-session-journal/journal-observation.test-support'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { botChatSessions } from './bot-chat-session'
import { admitToChat } from './bot-chat-admit'

describe("a started suggestion's ask, admitted to the bot's Chat", () => {
  let rig: QueuedMessageTestRig | undefined
  afterEach(async () => {
    await rig?.dispose()
    rig = undefined
  })

  /** The bot's Chat is the rig's real native-chat session. */
  async function setup() {
    rig = await createQueuedMessageTestRig()
    const current = rig
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Chat reads only these fields.
    const bot = {
      id: 'bot-1',
      agent: 'codex',
      chatSessionId: HOST_TEST_SESSION,
      folderWorkspaceId: 'home'
    } as Bot
    const chats = botChatSessions({
      bots: { list: () => [bot], setChatSession: async () => bot },
      host: async () => current.host,
      createChat: async () => {
        throw new Error('the Chat already exists')
      },
      showTab: async () => {},
      closeChat: async () => ({ stopped: true }),
      dropUnreadMail: async () => {}
    })
    return { chats, rig: current }
  }

  async function sentTexts(rig: QueuedMessageTestRig): Promise<string[]> {
    const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
    return (await readTestJournalItems(journal)).flatMap(({ body }) =>
      body.kind === 'message' && body.role === 'user'
        ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
        : []
    )
  }

  async function queuedTexts(rig: QueuedMessageTestRig): Promise<string[]> {
    const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
    return (await journal.queuedMessages.list())
      .filter((row) => row.state === 'waiting')
      .flatMap((row) =>
        row.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      )
  }

  it('queues behind a running turn, settling once the Chat holds it', async () => {
    const { chats, rig } = await setup()
    await rig.workingSend()

    await admitToChat(chats, 'bot-1', 'Review PR #12')

    expect(await queuedTexts(rig)).toEqual(['Review PR #12'])
    expect(await sentTexts(rig)).toEqual(['work on this'])
  })

  it('is sent when the Chat is idle', async () => {
    const { chats, rig } = await setup()

    await admitToChat(chats, 'bot-1', 'Review PR #12')

    expect(await queuedTexts(rig)).toEqual([])
    expect(await sentTexts(rig)).toEqual(['Review PR #12'])
  })

  it("an older host's params drop `send`, so it hands the ask back to draft", () => {
    const start = { botId: 'bot-1', suggestionId: 's-1', send: true }
    expect(getCompiledSchema(BotSuggestionAct).parse(start)).toEqual({
      botId: 'bot-1',
      suggestionId: 's-1'
    })
    expect(getCompiledSchema(BotSuggestionStart).parse(start)).toEqual(start)
  })
})
