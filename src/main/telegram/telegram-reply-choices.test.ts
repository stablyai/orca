// Real wiring: sendTelegramChoices -> outbox -> FakeTelegramServer, and a press -> router -> bridge -> chat.
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import {
  createRealSeamHarness,
  scoutBot
} from '../external-conversations/local-dm-own-chats.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { sendTelegramChoices } from './telegram-send-choices'
import { TelegramStateStore } from './telegram-state-store'

describe('buttons under a Telegram reply', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  it('takes the first press of an allowed person on a reply’s buttons, after a restart too, and never a command', async () => {
    const bot = scoutBot([{ id: '600', name: 'Sam', source: 'telegram', workspaceId: '10' }])
    const h = createRealSeamHarness(bot, () => {})
    cleanups.push(() => h.close())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reply reads only connectorReplies().
    const chats = { deps: { store: { connectorReplies: () => h.replyJournal } } } as never
    setStructuredAgentSessionHost(chats)
    cleanups.push(() => setStructuredAgentSessionHost(null))
    const server = new FakeTelegramServer()
    await server.start()
    cleanups.push(() => server.close())
    const token = '10:TEST_ONLY_telegram_choice'
    server.registerBot(token, { id: 10, is_bot: true, first_name: 'Scout' })
    const client = new TelegramBotApiClient({ token, apiBaseUrl: server.baseUrl })
    const key = { source: 'telegram' as const, externalId: 'telegram:10:-100:topic:23' }
    const sessionId = testOrcaSessionId('00000002')
    h.runOrcaTypedTurn(sessionId, 'Start', 'Ready')
    h.seam.linkChat(key, {
      sessionId,
      agent: bot.agent,
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      bot: { kind: 'bot', botId: bot.id }
    })
    const start = () => {
      const stateStore = new TelegramStateStore(join(h.dir, 'telegram.json'))
      const bridge = new TelegramBridge({
        stateStore,
        host: () => h.host,
        seam: () => h.seam,
        getClient: () => client,
        listConnectedBotIds: () => ['10'],
        getBotForTelegramId: () => bot,
        replyJournal: () => h.replyJournal
      })
      cleanups.push(() => bridge.stopWatching())
      return { bridge, stateStore }
    }
    const before = start()
    const telegramHost = {
      stateStore: before.stateStore,
      repliesFilled: () => void before.bridge.drainReplies(),
      getClient: () => client,
      getCredential: () => ({ botId: bot.id }),
      toStatus: null,
      recentContext: null
    }
    const text = `Ship it?\n\n${'More detail. '.repeat(400)}`
    const reply = { paneKey: chatPaneKey(sessionId), key, turnId: 1 }
    const send = (
      replyId: string,
      text: string,
      pollState = 'ok',
      getClient: () => TelegramBotApiClient | null = () => client
    ) =>
      sendTelegramChoices(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the buttons read only the Telegram host.
        {
          parts: {
            bots: {
              telegramHost: {
                ...telegramHost,
                getClient,
                toStatus: () => ({
                  pollState,
                  ownerTelegramUserId: '500',
                  botUsername: 'scout_bot'
                })
              }
            }
          }
        } as never,
        bot,
        { ...reply, replyId, text },
        ['Yes', '!compact']
      )
    expect(await send('ship', text, 'ok', () => null)).toEqual({
      refused: "Nothing was posted: this bot's Telegram isn't connected."
    })
    expect(await send('ship', text, 'conflict')).toMatchObject({
      refused: expect.stringMatching(/^Nothing was posted: .* can send but not receive/)
    })
    expect(await send('ship', text)).toEqual({})
    expect(await send('lost', 'Sure?')).toEqual({})
    setStructuredAgentSessionHost(null)
    before.bridge.stopWatching()
    await before.stateStore.flush()
    const posts = server.recordedCalls.filter(({ method }) => method === 'sendMessage')
    expect(posts).toHaveLength(3)
    const buttons = posts.flatMap(({ body }) => JSON.stringify(body).match(/c:[^"\\]+/g) ?? [])
    const [yes, compact, lost] = buttons

    const { bridge, stateStore } = start()
    await stateStore.load()
    const recentContext = new TelegramRecentContext()
    const router = new TelegramRouter({ stateStore, recentContext, getBot: () => bot })
    let update = 0
    const press = async (id: number, data: string, on = {}) => {
      update += 1
      const chat = { id: -100, type: 'supergroup' as const }
      const routed = await router.routeUpdate(
        {
          telegramBotId: '10',
          botId: bot.id,
          botToken: token,
          botUsername: 'scout_bot',
          botName: 'Scout',
          ownerUserId: '500',
          updatedAt: '2026-01-01'
        },
        {
          update_id: update,
          callback_query: {
            id: String(update),
            data,
            from: { id, first_name: 'Sam', is_bot: false },
            message: {
              chat,
              message_id: 1000,
              date: 1,
              message_thread_id: 23,
              text: 'More detail.',
              ...on
            }
          }
        }
      )
      if (routed.kind !== 'callback') {
        throw new Error(`Not a press: ${routed.kind}`)
      }
      await bridge.handleCallback(routed)
    }
    await press(700, yes!)
    // From another topic, on a deleted message, and a week later.
    await press(500, yes!, { message_thread_id: 24 })
    await press(500, yes!, { date: 0, text: undefined })
    const late = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 60 * 60 * 1000)
    await press(500, yes!)
    late.mockRestore()
    bot.paused = true
    await press(500, yes!)
    bot.paused = false
    expect(h.textsIn(sessionId).slice(1)).toEqual([])
    await Promise.all([press(600, compact!), press(500, yes!)])
    await press(500, yes!)
    const said = h.textsIn(sessionId).slice(1)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('!compact')
    expect(said[0]).toContain('which said:\nShip it?')
    const shown = server.recordedCalls.map(({ method, body }) => [method, body.text])
    const popups = shown.filter(([method]) => method === 'answerCallbackQuery')
    const expired = 'These choices have expired; write your answer in the chat instead.'
    expect(popups.map(([, text]) => text)).toEqual([
      expect.stringContaining('Only the bot’s owner'),
      expired,
      expired,
      expired,
      'Scout is paused. Turn it back on in Orca.',
      undefined,
      'Another answer is on its way to the bot.',
      'Already answered.'
    ])
    expect(shown.map(([method]) => method)).not.toContain('editMessageText')
    expect(shown.map(([method]) => method)).toContain('setMessageReaction')

    // The chat may or may not have it: no check mark, and no second press.
    const sending = vi
      .spyOn(h.seam, 'send')
      .mockResolvedValue({ outcome: 'unknown', reason: 'writer_failed' })
    const seen = server.recordedCalls.length
    await press(500, lost!, { message_id: 1001 })
    await press(500, lost!, { message_id: 1001 })
    expect(sending).toHaveBeenCalledTimes(1)
    const unsure = server.recordedCalls.slice(seen)
    expect(unsure.map(({ method }) => method)).not.toContain('editMessageReplyMarkup')
    expect(
      unsure.filter(({ body }) => String(body.text).startsWith('Couldn’t confirm'))
    ).toHaveLength(2)
  })
})
