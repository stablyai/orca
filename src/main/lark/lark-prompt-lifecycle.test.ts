import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { ConnectorPrompt } from '#shared/connectors/connector-cloud-contract'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'
import { larkConversationExternalId } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makePromptSeam() {
  const listeners = new Set<ConversationWatchListener>()
  let nextAnswerOutcome: Delivery | null = null
  let openAsync: { itemId: string; text: string; header?: string } | null = null

  const delivered: string[] = []
  const receipted = new Set<string>()
  const contexts: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods exercised by prompt lifecycle tests.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: () => null,
    receipts: {
      known: (_key: unknown, id: string) => receipted.has(id),
      run: (_k: unknown, _i: unknown, _m: unknown, _p: unknown, go: () => Promise<Delivery>) => go()
    },
    start: async (_h: unknown, _k: unknown, id: string, input: { asker?: unknown }) => {
      delivered.push(id)
      contexts.push(JSON.stringify(input.asker))
      return { initial: { outcome: 'accepted' } }
    },
    answer: async () => {
      const outcome = nextAnswerOutcome ?? ({ outcome: 'accepted' } as const)
      nextAnswerOutcome = null
      return outcome
    },
    openAsyncQuestion: async () => openAsync,
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return {
    seam,
    delivered,
    receipted,
    contexts,
    emit: (event: ConversationEvent) => listeners.forEach((listener) => listener(event)),
    setNextAnswerOutcome: (delivery: Delivery | null) => {
      nextAnswerOutcome = delivery
    },
    setOpenAsync: (q: { itemId: string; text: string; header?: string } | null) => {
      openAsync = q
    }
  }
}

const LATER = 9_999_999_999_999

const askWords = (
  fake: ReturnType<typeof makePromptSeam>,
  externalId: string,
  promptId: string,
  text: string
) =>
  fake.emit({
    conversation: { source: 'lark', externalId },
    worktreeId: 'folder:scout',
    paneKey: 'pane:words',
    kind: 'prompt',
    prompt: { kind: 'unsupported', promptId, text, byReply: true, raisedBy: 'conversation' }
  })

const sayInLark = (server: FakeLarkServer, message: object, from = 'ou_owner_ada') =>
  server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: from }, sender_type: 'user' },
    message
  })

const emptyJournal: ConnectorReplyJournal = {
  read: async () => [],
  readOwed: async () => [],
  fillOutcomes: async () => true,
  sent: async () => undefined
}

describe('Lark prompt lifecycle', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createHarness() {
    const dir = mkdtempSync(join(tmpdir(), 'lark-prompt-lifecycle-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        larkApps: [{ appId: APP_SCOUT, region: 'lark', botName: 'Scout' }],
        members: []
      })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makePromptSeam()

    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => emptyJournal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)

    return { server, service, stateStore, fake, bots }
  }

  it('posts prompts without an in-memory turn and masks Orca-raised prompts in groups', async () => {
    const { server, stateStore, fake } = await createHarness()
    const dmExternalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_no_turn')
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_group_saved',
      rootMessageId: 'om_group_root_saved',
      chatId: 'oc_group_saved',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })
    const groupExternalId = larkConversationExternalId(APP_SCOUT, 'omt_group_saved')

    const dmPrompt: ConnectorPrompt = {
      promptId: 'prompt_no_turn_dm',
      kind: 'approval',
      tool: 'Bash',
      summary: '`pnpm lint`',
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      raisedBy: 'conversation'
    }
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: dmPrompt
    })
    await vi.waitFor(() =>
      expect(
        server.ops.filter(
          (op) =>
            op.kind === 'send' &&
            op.targetId === 'oc_dm_no_turn' &&
            op.content?.includes('Approve Bash')
        )
      ).toHaveLength(1)
    )

    // Re-emitting the same promptId while open does not duplicate the card.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm',
      prompt: dmPrompt
    })

    // Persisted group thread receives conversation-raised prompts without an in-memory turn.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: groupExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:grp',
      prompt: {
        promptId: 'prompt_group_conv',
        kind: 'approval',
        tool: 'Edit',
        summary: 'edit file',
        options: [{ id: 'allow', label: 'Allow' }],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_group_root_saved' &&
            op.content?.includes('Approve Edit')
        )
      ).toBe(true)
    )

    // Group prompt raised in Orca is masked without leaking tool/summary/options.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId: groupExternalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:grp',
      prompt: {
        promptId: 'prompt_orca_group',
        kind: 'approval',
        tool: 'Bash',
        summary: 'SECRET_CMD_VALUE',
        options: [{ id: 'allow', label: 'PRIVATE_OPT' }],
        raisedBy: 'orca'
      }
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_group_root_saved' &&
            op.content?.includes('Needs attention in Orca.')
        )
      ).toBe(true)
    )
    expect(JSON.stringify(server.ops)).not.toMatch(/SECRET_CMD_VALUE|PRIVATE_OPT/)
    expect(
      server.ops.filter(
        (op) =>
          op.kind === 'send' &&
          op.targetId === 'oc_dm_no_turn' &&
          op.content?.includes('Approve Bash')
      )
    ).toHaveLength(1)
  })
  it('closes a card answered in Orca mid-post and refuses stale taps without reopening', async () => {
    const { server, fake } = await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_race')
    const base = {
      conversation: { source: 'lark' as const, externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:dm'
    }
    const prompt = (promptId: string, tool: string): ConnectorPrompt => ({
      promptId,
      kind: 'approval',
      tool,
      summary: 'run it',
      options: [{ id: 'allow', label: 'Allow' }],
      raisedBy: 'conversation'
    })
    const cardOp = (tool: string) =>
      server.ops.find((op) => op.kind === 'send' && op.content?.includes(`Approve ${tool}`))
    const patches = (messageId: string) =>
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === messageId)

    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const post = LarkRestClient.prototype.sendMessage
    const send = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockImplementationOnce(async function (this: LarkRestClient, input) {
        await held
        return post.call(this, input)
      })
    fake.emit({ ...base, kind: 'prompt', prompt: prompt('prompt_race', 'Race') })
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    fake.emit({
      ...base,
      kind: 'prompt',
      prompt: prompt('prompt_race', 'Race'),
      answered: true,
      answeredWith: 'Allow'
    })
    release()
    await vi.waitFor(() => expect(cardOp('Race')).toBeDefined())
    await vi.waitFor(() => expect(patches(cardOp('Race')!.messageId)).toHaveLength(1))
    expect(patches(cardOp('Race')!.messageId)[0]!.content).toContain('✓ **Allow**')

    fake.emit({ ...base, kind: 'prompt', prompt: prompt('prompt_stale', 'Stale') })
    await vi.waitFor(() => expect(cardOp('Stale')).toBeDefined())
    const answer = vi.spyOn(fake.seam, 'answer')
    const tap = () =>
      server.pushEvent(APP_SCOUT, 'card.action.trigger', {
        operator: { open_id: 'ou_owner_ada' },
        action: {
          tag: 'button',
          value: { action: 'answer', promptId: 'prompt_stale', optionId: 'allow' }
        },
        context: { open_message_id: cardOp('Stale')!.messageId, open_chat_id: 'oc_dm_race' }
      })
    fake.setNextAnswerOutcome({ outcome: 'refused', reason: 'prompt_not_pending' })
    expect((await tap()).ackData).toMatchObject({
      toast: { content: 'This prompt is no longer pending.' },
      card: { data: { header: { template: 'grey' } } }
    })
    expect((await tap()).ackData).toMatchObject({
      toast: { content: 'This prompt is no longer pending.' }
    })
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('answers a shown question with typed words, not with a file or words sent before it', async () => {
    const { server, service, fake } = await createHarness()
    const chatId = 'oc_dm_words'
    const key = { source: 'lark', externalId: larkConversationExternalId(APP_SCOUT, chatId) }
    const answer = vi.spyOn(fake.seam, 'answer')
    const ask = (promptId: string) => askWords(fake, key.externalId, promptId, 'Which seeds?')
    ask('prompt_words')
    const card = () => server.ops.find((op) => op.content?.includes('Which seeds?'))
    await vi.waitFor(() => expect(card()?.content).toContain('Type your answer here.'))
    const say = (id: string, type: string, content: object, at: number | null = LATER) =>
      sayInLark(server, {
        message_id: id,
        chat_id: chatId,
        chat_type: 'p2p',
        message_type: type,
        create_time: at === null ? undefined : String(at),
        content: JSON.stringify(content)
      })

    await say('om_early', 'text', { text: 'hello' }, 1_700_000_000_000)
    await say('om_photo', 'post', {
      content: [
        [
          { tag: 'text', text: 'these' },
          { tag: 'img', image_key: 'img_1' }
        ]
      ]
    })
    await say('om_bundle', 'merge_forward', { text: 'Merged and Forwarded Message' })
    await say('om_no_time', 'text', { text: 'hi' }, null)
    const others = ['om_early', 'om_photo', 'om_bundle', 'om_no_time']
    await vi.waitFor(() => expect(fake.delivered).toEqual(others))
    expect(answer).not.toHaveBeenCalled()

    await say('om_words', 'text', { text: 'Poppies' })
    await vi.waitFor(() =>
      expect(
        server.ops.find((op) => op.kind === 'patch' && op.messageId === card()!.messageId)?.content
      ).toMatch(/Which seeds\?.*Answered here/)
    )
    expect(answer).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      key,
      'prompt_words',
      { text: 'Poppies' },
      expect.objectContaining({ deliveryId: 'om_words' })
    )
    // Handled before a restart and sent again: it stops before a turn and its Working card open.
    fake.receipted.add('om_again')
    await say('om_again', 'text', { text: 'Poppies' })
    await say('om_next', 'text', { text: 'thanks' })
    await vi.waitFor(() => expect(fake.delivered).toEqual([...others, 'om_next']))

    // No event closes a question once nothing watches the chat.
    ask('prompt_unwatched')
    const { promptCards } = service.router
    await vi.waitFor(() => expect(promptCards.awaitingWords(key.externalId)).toBeDefined())
    service.stop()
    expect(promptCards.awaitingWords(key.externalId)).toBeUndefined()
  })

  it('leaves a reply to an older message out of the open question, in chats, topics and groups', async () => {
    const { server, stateStore, fake } = await createHarness()
    const answer = vi.spyOn(fake.seam, 'answer')
    const card = (text: string) => server.ops.find((op) => op.content?.includes(text))
    const say = (chat: object, id: string, text: string, aimed: object, from?: string) =>
      sayInLark(
        server,
        {
          message_id: id,
          message_type: 'text',
          create_time: String(LATER),
          content: JSON.stringify({ text }),
          ...chat,
          ...aimed
        },
        from
      )
    const dm = { chat_id: 'oc_kitchen', chat_type: 'p2p' }
    const topic = { chat_id: 'oc_yard', chat_type: 'group', thread_id: 'omt_1', root_id: 'om_1' }
    const plain = { chat_id: 'oc_roof', chat_type: 'group', root_id: 'om_2' }
    for (const { chat, containerId, aimedAt } of [
      { chat: dm, containerId: 'oc_kitchen', aimedAt: () => undefined },
      // A topic's messages reply to its first one.
      { chat: topic, containerId: 'omt_1', aimedAt: () => 'om_1' },
      // Nothing else reaches the question where Lark refuses topics.
      { chat: plain, containerId: 'om_2', aimedAt: (cardId: string) => cardId }
    ]) {
      if (chat !== dm) {
        stateStore.upsertThread({
          appId: APP_SCOUT,
          threadId: containerId,
          rootMessageId: containerId === 'omt_1' ? 'om_1' : 'om_2',
          chatId: chat.chat_id,
          botId: 'bot-scout',
          now: 1_700_000_000_000
        })
      }
      const text = `Which pots for the ${chat.chat_id.slice(3)}?`
      const externalId = larkConversationExternalId(APP_SCOUT, containerId)
      askWords(fake, externalId, text, text)
      await vi.waitFor(() => expect(card(text)).toBeDefined())
      expect(card(text)!.content!.includes('Type your answer here.')).toBe(chat !== plain)
      expect(card(text)!.content!.includes('Reply to this message to answer.')).toBe(chat === plain)

      answer.mockClear()
      await say(chat, `om_old_${containerId}`, '2', { parent_id: 'om_closed_question' })
      await vi.waitFor(() => expect(fake.delivered).toContain(`om_old_${containerId}`))
      expect(answer).not.toHaveBeenCalled()
      await say(chat, `om_rae_${containerId}`, 'we have no hose', { parent_id: 'om_2' }, 'ou_rae')
      await say(chat, `om_new_${containerId}`, '1, 3', {
        parent_id: aimedAt(card(text)!.messageId!)
      })
      await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
      expect(answer.mock.calls[0]?.slice(2, 4)).toEqual([text, { text: '1, 3' }])
      if (chat === plain) {
        // An answer takes nothing along, so Rae's line comes with the next message.
        await say(chat, 'om_after', 'go on', { parent_id: 'om_2' })
        await vi.waitFor(() => expect(fake.delivered).toContain('om_after'))
        expect(fake.contexts.at(-1)).toContain('we have no hose')
      }
    }
  })

  it('requires structured @mention before answering a group-topic question by typing when requireMentionInGroupTopics is on', async () => {
    const { server, service, stateStore, fake, bots } = await createHarness()
    bots[0]!.larkApps = [
      {
        appId: APP_SCOUT,
        region: 'lark',
        botName: 'Scout',
        requireMentionInGroupTopics: true
      }
    ]
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_gated',
      rootMessageId: 'om_root_gated',
      chatId: 'oc_gated',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'om_stream_gated',
      rootMessageId: 'om_stream_gated',
      chatId: 'oc_gated',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_dm_gated',
      rootMessageId: 'om_dm_root',
      chatId: 'oc_dm_gated',
      botId: 'bot-scout',
      direct: true,
      now: 1_700_000_000_000
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'omt_gated')
    const streamExternalId = larkConversationExternalId(APP_SCOUT, 'om_stream_gated')
    const dmExternalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_gated')
    const dmTopicExternalId = larkConversationExternalId(APP_SCOUT, 'omt_dm_gated')
    const answer = vi.spyOn(fake.seam, 'answer')

    // 1) Open typed-answer prompt in a gated group topic tells the user to @mention the bot.
    askWords(fake, externalId, 'prompt_gated', 'Pick a target?')
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Pick a target?'))).toBe(true)
    )
    const gatedCard = server.ops.find((op) => op.content?.includes('Pick a target?'))!
    expect(gatedCard.content).toContain('Mention @Scout here to answer.')
    expect(gatedCard.content).toContain('请在此 @Scout 输入你的回答。')
    expect(gatedCard.content).not.toContain('Type your answer here.')

    // Unmentioned reply, plain-text pseudo-@, and unauthorized @mention are all blocked.
    await sayInLark(server, {
      message_id: 'om_unmentioned_ans',
      chat_id: 'oc_gated',
      chat_type: 'group',
      thread_id: 'omt_gated',
      root_id: 'om_root_gated',
      parent_id: 'om_root_gated',
      message_type: 'text',
      create_time: String(LATER),
      content: JSON.stringify({ text: 'staging' }),
      mentions: []
    })
    await sayInLark(server, {
      message_id: 'om_plaintext_pseudo_mention_ans',
      chat_id: 'oc_gated',
      chat_type: 'group',
      thread_id: 'omt_gated',
      root_id: 'om_root_gated',
      parent_id: 'om_root_gated',
      message_type: 'text',
      create_time: String(LATER),
      content: JSON.stringify({ text: '@Scout staging' }),
      mentions: []
    })
    await sayInLark(
      server,
      {
        message_id: 'om_stranger_mentioned_ans',
        chat_id: 'oc_gated',
        chat_type: 'group',
        thread_id: 'omt_gated',
        root_id: 'om_root_gated',
        parent_id: 'om_root_gated',
        message_type: 'text',
        create_time: String(LATER),
        content: JSON.stringify({ text: '@_user_1 hijacked' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      },
      'ou_stranger'
    )
    expect(answer).not.toHaveBeenCalled()
    expect(fake.delivered).toEqual([])

    // Structured @mention strips the mention placeholder and answers the open question.
    await sayInLark(server, {
      message_id: 'om_mentioned_ans',
      chat_id: 'oc_gated',
      chat_type: 'group',
      thread_id: 'omt_gated',
      root_id: 'om_root_gated',
      parent_id: 'om_root_gated',
      message_type: 'text',
      create_time: String(LATER),
      content: JSON.stringify({ text: '@_user_1 prod' }),
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
    })
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.content?.includes('Answered here'))
      ).toBe(true)
    )
    expect(answer.mock.calls[0]?.slice(2, 4)).toEqual(['prompt_gated', { text: 'prod' }])
    expect(fake.delivered).toEqual([])

    // 2) Stale card tap after restart while question is still open tells the user to @mention in the topic,
    // while still refusing unauthorized operators before exposing the question.
    fake.setOpenAsync({ itemId: 'item_gated', text: 'Still open?' })
    const tapStale = (
      extId: string,
      openMessageId: string,
      openChatId: string,
      operatorOpenId = 'ou_owner_ada'
    ) =>
      server.pushEvent(APP_SCOUT, 'card.action.trigger', {
        operator: { open_id: operatorOpenId },
        action: {
          tag: 'button',
          value: {
            action: 'answer',
            promptId: 'prompt_before_restart',
            optionId: 'a',
            externalId: extId
          }
        },
        context: { open_message_id: openMessageId, open_chat_id: openChatId }
      })
    const unauthorizedTap = await tapStale(externalId, 'om_stale_unauth', 'oc_gated', 'ou_stranger')
    expect(unauthorizedTap.ackData).toMatchObject({ toast: { type: 'warning' } })
    expect(JSON.stringify(unauthorizedTap.ackData)).not.toContain('Still open?')

    const gatedStaleTap = await tapStale(externalId, 'om_stale_gated', 'oc_gated')
    expect(gatedStaleTap.ackData).toMatchObject({
      toast: { type: 'info', content: 'Mention @Scout in this topic to answer.' }
    })
    expect(JSON.stringify(gatedStaleTap.ackData)).toContain('在此话题中 @Scout 即可回答。')

    // 3) Free-text item card (options: []) in a gated group topic also instructs @mention or Orca.
    const gatedItemMsgId = await service.bridge.putItemCard(externalId, {
      key: '11111111-1111-1111-1111-111111111111~1',
      title: 'Need details',
      body: 'Which region?',
      options: []
    })
    expect(gatedItemMsgId).toBeTruthy()
    const gatedItemOp = server.ops.find((op) => op.messageId === gatedItemMsgId)!
    expect(gatedItemOp.content).toContain('Mention @Scout here or answer in Orca.')
    expect(gatedItemOp.content).toContain('请在此 @Scout 或在 Orca 中回答。')

    // 4) Main group chat, DM, and DM topic keep their existing prompts even while the switch is ON.
    askWords(fake, streamExternalId, 'prompt_stream', 'Main chat question?')
    askWords(fake, dmExternalId, 'prompt_dm', 'DM question?')
    askWords(fake, dmTopicExternalId, 'prompt_dm_topic', 'DM topic question?')
    await vi.waitFor(() => {
      expect(server.ops.some((op) => op.content?.includes('Main chat question?'))).toBe(true)
      expect(server.ops.some((op) => op.content?.includes('DM question?'))).toBe(true)
      expect(server.ops.some((op) => op.content?.includes('DM topic question?'))).toBe(true)
    })
    expect(server.ops.find((op) => op.content?.includes('Main chat question?'))!.content).toContain(
      'Reply to this message to answer.'
    )
    expect(server.ops.find((op) => op.content?.includes('DM question?'))!.content).toContain(
      'Type your answer here.'
    )
    expect(server.ops.find((op) => op.content?.includes('DM topic question?'))!.content).toContain(
      'Type your answer here.'
    )
    expect((await tapStale(streamExternalId, 'om_stale_stream', 'oc_gated')).ackData).toMatchObject(
      { toast: { content: 'Reply to this message to answer.' } }
    )
    expect((await tapStale(dmExternalId, 'om_stale_dm', 'oc_dm_gated')).ackData).toMatchObject({
      toast: { content: 'Reply in this chat to answer.' }
    })
    expect(
      (await tapStale(dmTopicExternalId, 'om_stale_dm_topic', 'oc_dm_gated')).ackData
    ).toMatchObject({ toast: { content: 'Reply in this topic to answer.' } })
    const streamItemMsgId = await service.bridge.putItemCard(streamExternalId, {
      key: '11111111-1111-1111-1111-111111111111~4',
      title: 'Need details',
      body: 'Main chat item?',
      options: []
    })
    expect(server.ops.find((op) => op.messageId === streamItemMsgId)!.content).toContain(
      'Answer here or in Orca.'
    )
    const dmItemMsgId = await service.bridge.putItemCard(dmExternalId, {
      key: '11111111-1111-1111-1111-111111111111~2',
      title: 'Need details',
      body: 'DM item?',
      options: []
    })
    expect(server.ops.find((op) => op.messageId === dmItemMsgId)!.content).toContain(
      'Answer here or in Orca.'
    )

    // 5) Turning the switch OFF immediately restores default group-topic card prompts.
    bots[0]!.larkApps = [{ appId: APP_SCOUT, region: 'lark', botName: 'Scout' }]
    askWords(fake, externalId, 'prompt_off_again', 'Back to default?')
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Back to default?'))).toBe(true)
    )
    expect(server.ops.find((op) => op.content?.includes('Back to default?'))!.content).toContain(
      'Type your answer here.'
    )
    expect((await tapStale(externalId, 'om_stale_off_again', 'oc_gated')).ackData).toMatchObject({
      toast: { content: 'Reply in this topic to answer.' }
    })
    const offItemMsgId = await service.bridge.putItemCard(externalId, {
      key: '11111111-1111-1111-1111-111111111111~3',
      title: 'Need details',
      body: 'Default item?',
      options: []
    })
    expect(server.ops.find((op) => op.messageId === offItemMsgId)!.content).toContain(
      'Answer here or in Orca.'
    )
  })
})
