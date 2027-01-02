import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { LarkAppCredential } from './lark-credential-store'
import {
  DEFAULT_PAIRING_CODE_TTL_MS,
  larkConversationExternalId,
  LarkRouter,
  type LarkRoutedMessage
} from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_a1b2c3d4e5f60002'

function makeApp(overrides: Partial<LarkAppCredential>): LarkAppCredential {
  return {
    appId: APP_A,
    appSecret: 'sec_test',
    region: 'feishu',
    botId: 'bot-scout',
    ownerOpenId: 'ou_owner_ada',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('LarkRouter', () => {
  const stores: LarkStateStore[] = []

  afterEach(() => {
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  function setup(
    apps: LarkAppCredential[],
    botOverrides?: {
      paused?: boolean
      larkApps?: {
        appId: string
        region: 'feishu' | 'lark'
        botName?: string
        requireMentionInGroupTopics?: boolean
      }[]
      members?: {
        id: string
        name: string
        source: 'lark'
        workspaceId?: string
        kind?: 'app' | 'role' | 'group'
      }[]
      quotesAssistant?: (
        app: LarkAppCredential,
        event: { parentId?: string }
      ) => Promise<boolean | undefined>
      onUnaskedMessage?: (heard: { event: { messageId: string } }) => Promise<void>
    }
  ) {
    const stateStore = new LarkStateStore(':memory:')
    stores.push(stateStore)
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: botOverrides?.paused ?? false,
      ...(botOverrides?.larkApps ? { larkApps: botOverrides.larkApps } : {}),
      members: botOverrides?.members ?? [
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_A }
      ]
    })
    const routed: LarkRoutedMessage[] = []
    const notices: { appId: string; sender: string; text: string }[] = []
    const notes: { appId: string; sender: string; text: string }[] = []
    const paired: { appId: string; ownerOpenId: string }[] = []
    const stops: { appId: string; externalId: string }[] = []
    const answers: { promptId: string; optionId: string; actorOpenId: string }[] = []
    let nowMs = 1_700_000_000_000

    const router = new LarkRouter({
      stateStore,
      getApp: (id) => apps.find((a) => a.appId === id) ?? null,
      getBot: (id) => (id === bot.id ? bot : null),
      quotesAssistant: botOverrides?.quotesAssistant,
      isMessageGone: async (ev) => ev.messageId === 'om_grp_recalled',
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      onUnaskedMessage: botOverrides?.onUnaskedMessage,
      sendNotice: async (app, ev, text) =>
        void notices.push({ appId: app.appId, sender: ev.senderOpenId, text }),
      sendNote: async (app, ev, text) =>
        void notes.push({ appId: app.appId, sender: ev.senderOpenId, text }),
      onOwnerPaired: async (app, ownerOpenId) =>
        void paired.push({ appId: app.appId, ownerOpenId }),
      onPromptAnswer: async (prompt, optionId, actorOpenId) => {
        answers.push({ promptId: prompt.promptId, optionId, actorOpenId })
        return true
      },
      onStopRequested: async (appId, externalId) => {
        stops.push({ appId, externalId })
        return true
      },
      now: () => nowMs
    })
    return {
      router,
      stateStore,
      routed,
      notices,
      notes,
      paired,
      stops,
      answers,
      advanceMs: (ms: number) => {
        nowMs += ms
      }
    }
  }

  it('scopes invited members strictly to their workspaceId appId (app-A member rejected on app-B)', async () => {
    const { router, routed, notices } = setup([
      makeApp({ appId: APP_A, botOpenId: 'ou_bot_a' }),
      makeApp({ appId: APP_B, botOpenId: 'ou_bot_b' })
    ])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_a',
      chatId: 'oc_dm_a',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'allowed on A' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_B,
      messageId: 'om_b',
      chatId: 'oc_dm_b',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'blocked on B' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(1)
    expect(routed[0]?.app.appId).toBe(APP_A)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ appId: APP_B, sender: 'ou_member_sam' })
  })

  it('routes authorized attachment-only DMs while refusing strangers', async () => {
    const { router, routed, notices } = setup([makeApp({ appId: APP_A })])
    const imageDm = (messageId: string, senderOpenId: string) => ({
      appId: APP_A,
      messageId,
      chatId: `oc_dm_${senderOpenId}`,
      chatType: 'p2p',
      msgType: 'image',
      content: JSON.stringify({ image_key: 'img_v2_fixture' }),
      senderOpenId,
      senderType: 'user',
      mentions: []
    })

    await router.handleMessage(imageDm('om_img_1', 'ou_member_sam'))
    await router.handleMessage(imageDm('om_img_2', 'ou_stranger'))

    expect(routed).toHaveLength(1)
    expect(routed[0]).toMatchObject({ text: '', role: 'member' })
    expect(notices).toEqual([
      {
        appId: APP_A,
        sender: 'ou_stranger',
        text: 'Only the bot’s owner and people they added can ask Scout. Ask the owner to add you.'
      }
    ])
  })

  it('caps owner pairing attempts (5 per sender, 10 per code) and refuses to replace an existing owner', async () => {
    // 1) Existing owner cannot be replaced through pairing.
    const withOwner = setup([makeApp({ appId: APP_A, ownerOpenId: 'ou_owner_ada' })])
    withOwner.router.setPairingCode(APP_A, '123456')
    await withOwner.router.handleMessage({
      appId: APP_A,
      messageId: 'om_hijack',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 123456' }),
      senderOpenId: 'ou_attacker',
      senderType: 'user',
      mentions: []
    })
    expect(withOwner.paired).toHaveLength(0)

    // 2) Per-sender cap: 5 wrong guesses lock out that sender even when they later send the right code.
    const perSender = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perSender.router.setPairingCode(APP_A, '654321')
    for (let i = 0; i < 5; i += 1) {
      await perSender.router.handleMessage({
        appId: APP_A,
        messageId: `om_wrong_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: `pair 00000${i}` }),
        senderOpenId: 'ou_guesser',
        senderType: 'user',
        mentions: []
      })
    }
    await perSender.router.handleMessage({
      appId: APP_A,
      messageId: 'om_right_too_late',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 654321' }),
      senderOpenId: 'ou_guesser',
      senderType: 'user',
      mentions: []
    })
    expect(perSender.paired).toHaveLength(0)

    // 3) Per-code cap: 10 wrong guesses across multiple senders void the code for everyone.
    const perCode = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perCode.router.setPairingCode(APP_A, '987654')
    for (let i = 0; i < 10; i += 1) {
      await perCode.router.handleMessage({
        appId: APP_A,
        messageId: `om_multi_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: 'pair 111111' }),
        senderOpenId: `ou_guesser_${Math.floor(i / 4)}`,
        senderType: 'user',
        mentions: []
      })
    }
    await perCode.router.handleMessage({
      appId: APP_A,
      messageId: 'om_real_owner',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 987654' }),
      senderOpenId: 'ou_real_owner',
      senderType: 'user',
      mentions: []
    })
    expect(perCode.paired).toHaveLength(0)

    // 4) Valid pairing succeeds when no owner is set and within limits.
    const valid = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    valid.router.setPairingCode(APP_A, '445566')
    await valid.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 445566' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(valid.paired).toEqual([{ appId: APP_A, ownerOpenId: 'ou_owner_ada' }])

    // 5) Only the shown `pair <code>` command pairs: a bare code is an ordinary message.
    const bare = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    bare.router.setPairingCode(APP_A, '778899')
    await bare.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok_bare',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: '778899' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    expect(bare.paired).toEqual([])
    expect(bare.router.getActivePairingCode(APP_A)).toBe('778899')

    // 6) Active pairing code stays valid up to DEFAULT_PAIRING_CODE_TTL_MS (1h) and expires past it.
    let clock = 1_700_000_000_000
    const expiring = new LarkRouter({
      stateStore: new LarkStateStore(':memory:'),
      getApp: () => makeApp({ appId: APP_A, ownerOpenId: undefined }),
      getBot: () => makeTestBot({ id: 'bot-scout', name: 'Scout' }),
      onAuthorizedMessage: async () => undefined,
      sendNotice: async () => undefined,
      now: () => clock
    })
    expiring.setPairingCode(APP_A, '112233')
    clock += DEFAULT_PAIRING_CODE_TTL_MS - 1_000
    expect(expiring.getActivePairingCode(APP_A)).toBe('112233')
    clock += 2_000
    expect(expiring.getActivePairingCode(APP_A)).toBeUndefined()
  })

  it('rejects Stop card clicks whose externalId belongs to a different app', async () => {
    const { router, stops } = setup([makeApp({ appId: APP_A }), makeApp({ appId: APP_B })])
    const crossApp = await router.handleCardAction({
      appId: APP_B,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(crossApp).toEqual({
      toast: { type: 'warning', content: 'This stop button does not belong to this bot.' }
    })
    expect(stops).toHaveLength(0)

    const strangerStop = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_stranger_nora',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(strangerStop).toEqual({
      toast: {
        type: 'warning',
        content:
          'Only the bot’s owner and people they added can stop this. Ask the owner to add you.'
      }
    })
    expect(stops).toHaveLength(0)

    const memberStop = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_member_sam',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(memberStop).toEqual({ toast: { type: 'info', content: 'Stopping…' } })

    const sameApp = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(sameApp).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(stops).toEqual([
      { appId: APP_A, externalId: larkConversationExternalId(APP_A, 'oc_1') },
      { appId: APP_A, externalId: larkConversationExternalId(APP_A, 'oc_1') }
    ])
    vi.restoreAllMocks()
  })

  it('admits group @mentions in listed groups (not DMs, not unmentioned, not unlisted groups) and refuses approval/Stop for group-only members', async () => {
    const { router, stateStore, routed, notices, stops, answers } = setup(
      [
        makeApp({ appId: APP_A, botOpenId: 'ou_bot_scout' }),
        makeApp({ appId: APP_B, botOpenId: 'ou_bot_b' })
      ],
      {
        members: [
          { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_A },
          {
            id: 'oc_grp_allowed',
            name: 'Product Eng',
            source: 'lark',
            workspaceId: APP_A,
            kind: 'group'
          }
        ]
      }
    )

    // 1) Group-only member @mentions the bot in the listed group -> admitted as member with senderOpenId stamped.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_grp_ask_1',
      chatId: 'oc_grp_allowed',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 check build status' }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
    })
    expect(routed).toHaveLength(1)
    expect(routed[0]).toMatchObject({
      role: 'member',
      isGroup: true,
      text: 'check build status'
    })
    expect(routed[0]!.event.senderOpenId).toBe('ou_group_only_nora')

    // 2) Inside a tracked thread in that listed group: unmentioned reply buffers without waking; @mention wakes.
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_grp_thread',
      rootMessageId: 'om_grp_ask_1',
      chatId: 'oc_grp_allowed',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_grp_unmentioned',
      chatId: 'oc_grp_allowed',
      chatType: 'group',
      threadId: 'omt_grp_thread',
      rootId: 'om_grp_ask_1',
      msgType: 'text',
      content: JSON.stringify({ text: 'just chatting in thread' }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(1)

    const followup = {
      appId: APP_A,
      messageId: 'om_grp_followup',
      chatId: 'oc_grp_allowed',
      chatType: 'group',
      threadId: 'omt_grp_thread',
      rootId: 'om_grp_ask_1',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 now rerun tests' }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
    }
    // A recalled @mention wakes nobody and leaves the buffered line for the next one.
    await router.handleMessage({ ...followup, messageId: 'om_grp_recalled' })
    expect(routed).toHaveLength(1)
    await router.handleMessage(followup)
    expect(routed).toHaveLength(2)
    expect(routed[1]).toMatchObject({
      role: 'member',
      isGroup: true,
      existingThreadId: 'omt_grp_thread',
      text: 'now rerun tests',
      teammateContext: [{ userId: 'ou_group_only_nora', text: 'just chatting in thread' }]
    })

    // 3) Unlisted group @mention and cross-app @mention are refused.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_other_grp',
      chatId: 'oc_grp_unlisted',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 hi' }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
    })
    await router.handleMessage({
      appId: APP_B,
      messageId: 'om_app_b_grp',
      chatId: 'oc_grp_allowed',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 hi' }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_b', name: 'Scout' }]
    })
    expect(routed).toHaveLength(2)

    // 4) DM from that group-only member is refused with today's message.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_dm_nora',
      chatId: 'oc_dm_nora',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'help me in DM' }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(2)
    expect(notices).toContainEqual({
      appId: APP_A,
      sender: 'ou_group_only_nora',
      text: 'Only the bot’s owner and people they added can ask Scout. Ask the owner to add you.'
    })

    // 5) Approval and Stop card actions are refused for group-only members, allowed for owner/invited person.
    const threadExternalId = larkConversationExternalId(APP_A, 'omt_grp_thread')
    await router.promptCards.handle(
      {
        kind: 'prompt',
        conversation: { source: 'lark', externalId: threadExternalId },
        worktreeId: 'wt-1',
        paneKey: 'pane-1',
        prompt: {
          kind: 'approval',
          promptId: 'prompt_1',
          tool: 'shell',
          summary: 'Run shell command',
          raisedBy: 'conversation',
          options: [{ id: 'allow', label: 'Allow' }]
        }
      },
      {
        post: async () => ({
          appId: APP_A,
          externalId: threadExternalId,
          promptId: 'prompt_1',
          kind: 'approval',
          title: 'Run shell command',
          openMessageId: 'om_prompt_1',
          options: [{ id: 'allow', label: 'Allow' }]
        }),
        retire: async () => undefined
      }
    )

    const groupStop = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_group_only_nora',
      openMessageId: 'om_status_1',
      openChatId: 'oc_grp_allowed',
      actionValue: {
        action: 'stop',
        externalId: larkConversationExternalId(APP_A, 'omt_grp_thread')
      }
    })
    expect(groupStop).toEqual({
      toast: {
        type: 'warning',
        content:
          'Only the bot’s owner and people they added can stop this. Ask the owner to add you.'
      }
    })
    expect(stops).toHaveLength(0)

    const groupApprove = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_group_only_nora',
      openMessageId: 'om_prompt_1',
      openChatId: 'oc_grp_allowed',
      actionValue: { action: 'answer', optionId: 'allow' }
    })
    expect(groupApprove).toEqual({
      toast: {
        type: 'warning',
        content: 'Only the bot’s owner and people they added can answer. Ask the owner to add you.'
      }
    })
    expect(answers).toHaveLength(0)

    const ownerApprove = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_prompt_1',
      openChatId: 'oc_grp_allowed',
      actionValue: { action: 'answer', optionId: 'allow' }
    })
    expect(ownerApprove).toEqual({ toast: { type: 'success', content: 'Response sent.' } })
    expect(answers).toEqual([
      { promptId: 'prompt_1', optionId: 'allow', actorOpenId: 'ou_owner_ada' }
    ])
  })

  it('requires structured current-bot mention on tracked group-topic follow-ups only when enabled, without regressing DM, main chat, auth, Stop, or sibling apps', async () => {
    const unasked: string[] = []
    const appA = makeApp({ appId: APP_A, botOpenId: 'ou_bot_scout', botName: 'Scout' })
    const appB = makeApp({ appId: APP_B, botOpenId: 'ou_bot_pip', botName: 'Pip' })
    const ctx = setup([appA, appB], {
      larkApps: [
        { appId: APP_A, region: 'feishu', botName: 'Scout' },
        { appId: APP_B, region: 'feishu', botName: 'Pip' }
      ],
      members: [
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_A },
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_B },
        { id: 'oc_grp_topic', name: 'Release', source: 'lark', workspaceId: APP_A, kind: 'group' }
      ],
      quotesAssistant: async (_app, ev) => ev.parentId === 'om_bot_reply',
      onUnaskedMessage: async (heard) => void unasked.push(heard.event.messageId)
    })
    const { router, stateStore, routed, notices, notes, stops } = ctx

    // Pre-existing followed topic on both apps + tracked main-chat quote chain on APP_A.
    for (const appId of [APP_A, APP_B]) {
      stateStore.upsertThread({
        appId,
        threadId: 'omt_followed',
        rootMessageId: 'om_root_1',
        chatId: 'oc_grp_topic',
        botId: 'bot-scout',
        now: 1_700_000_000_000
      })
    }
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'om_stream_root',
      rootMessageId: 'om_stream_root',
      chatId: 'oc_grp_topic',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })

    const sendTopic = (
      appId: string,
      messageId: string,
      text: string,
      options: {
        senderOpenId?: string
        parentId?: string
        mentions?: { key: string; openId?: string; name?: string }[]
        msgType?: string
        content?: string
      } = {}
    ) =>
      router.handleMessage({
        appId,
        messageId,
        chatId: 'oc_grp_topic',
        chatType: 'group',
        threadId: 'omt_followed',
        rootId: 'om_root_1',
        parentId: options.parentId ?? 'om_root_1',
        msgType: options.msgType ?? 'text',
        content: options.content ?? JSON.stringify({ text }),
        senderOpenId: options.senderOpenId ?? 'ou_owner_ada',
        senderType: 'user',
        mentions: options.mentions ?? []
      })

    // Default OFF preserves old behavior: unmentioned follow-ups in a tracked group topic
    // (including plain or quoted "stop"/"停止") route to the model and never invoke stopsChain.
    await sendTopic(APP_A, 'om_default_off', 'follow up while switch is off')
    await sendTopic(APP_A, 'om_default_off_stop', 'stop')
    await sendTopic(APP_A, 'om_default_off_quote_stop', '停止', { parentId: 'om_bot_reply' })
    // Late topic root from an unlisted sender still reaches onUnaskedMessage while switch is OFF.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_late_root_off',
      chatId: 'oc_grp_topic',
      chatType: 'group',
      threadId: 'omt_followed',
      msgType: 'text',
      content: JSON.stringify({ text: 'late topic root while off' }),
      senderOpenId: 'ou_stranger',
      senderType: 'user',
      mentions: []
    })
    expect(routed.map((m) => m.event.messageId)).toEqual([
      'om_default_off',
      'om_default_off_stop',
      'om_default_off_quote_stop'
    ])
    expect(stops).toEqual([])
    expect(unasked).toEqual(['om_late_root_off'])

    // Turn ON requireMentionInGroupTopics for APP_A only (APP_B remains default OFF).
    const bot = router['deps'].getBot('bot-scout')!
    bot.larkApps = [
      { appId: APP_A, region: 'feishu', botName: 'Scout', requireMentionInGroupTopics: true },
      { appId: APP_B, region: 'feishu', botName: 'Pip' }
    ]

    // Unmentioned messages (including plain/quoted stop/停止, plain-text same-name, @other, @all,
    // wrong-openId same-name, sticker, paused) are silently ignored without calling model or stop.
    await sendTopic(APP_A, 'om_unmentioned', 'plain follow-up')
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_late_root_on',
      chatId: 'oc_grp_topic',
      chatType: 'group',
      threadId: 'omt_followed',
      msgType: 'text',
      content: JSON.stringify({ text: 'late topic root while on' }),
      senderOpenId: 'ou_stranger',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_untracked_topic_root_on',
      chatId: 'oc_grp_topic',
      chatType: 'group',
      threadId: 'omt_brand_new_untracked',
      msgType: 'text',
      content: JSON.stringify({ text: 'brand-new topic root while on' }),
      senderOpenId: 'ou_stranger',
      senderType: 'user',
      mentions: []
    })
    await sendTopic(APP_A, 'om_topic_stop', 'stop')
    await sendTopic(APP_A, 'om_topic_stop_zh', '停止')
    await sendTopic(APP_A, 'om_topic_quote_stop_zh', '停止', { parentId: 'om_bot_reply' })
    await sendTopic(APP_A, 'om_text_same_name', '@Scout plain text without structured mention')
    await sendTopic(APP_A, 'om_only_other', '@_user_1 asking Sam', {
      mentions: [{ key: '@_user_1', openId: 'ou_member_sam', name: 'Sam' }]
    })
    await sendTopic(APP_A, 'om_only_other_bot', '@_user_1 asking Pip', {
      mentions: [{ key: '@_user_1', openId: 'ou_bot_pip', name: 'Pip' }]
    })
    await sendTopic(APP_A, 'om_at_all', '@_all heads up', {
      mentions: [{ key: '@_all', openId: 'all', name: 'all' }]
    })
    await sendTopic(APP_A, 'om_same_name_wrong_id', '@_user_1 fake scout', {
      mentions: [{ key: '@_user_1', openId: 'ou_impostor_scout', name: 'Scout' }]
    })
    await sendTopic(APP_A, 'om_sticker_unmentioned', '', {
      msgType: 'sticker',
      content: JSON.stringify({ file_key: 'st_1' })
    })
    bot.paused = true
    await sendTopic(APP_A, 'om_paused_unmentioned', 'still ignored while paused')
    bot.paused = false

    expect(routed.map((m) => m.event.messageId)).toEqual([
      'om_default_off',
      'om_default_off_stop',
      'om_default_off_quote_stop'
    ])
    expect(stops).toEqual([])
    expect(notices).toEqual([])
    expect(notes).toEqual([])
    expect(unasked).toEqual(['om_late_root_off', 'om_untracked_topic_root_on'])

    // Sibling app APP_B (switch OFF) still admits unmentioned follow-ups in the same topic.
    await sendTopic(APP_B, 'om_app_b_unmentioned', 'Pip keeps default behavior')
    expect(routed.map((m) => m.event.messageId)).toEqual([
      'om_default_off',
      'om_default_off_stop',
      'om_default_off_quote_stop',
      'om_app_b_unmentioned'
    ])

    // Structured mention of APP_A's botOpenId works (alone or alongside another mention) and keeps auth intact.
    await sendTopic(APP_A, 'om_mentioned_owner', '@_user_1 check logs', {
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
    })
    await sendTopic(APP_A, 'om_mentioned_with_other', '@_user_1 @_user_2 review together', {
      senderOpenId: 'ou_group_only_nora',
      mentions: [
        { key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' },
        { key: '@_user_2', openId: 'ou_member_sam', name: 'Sam' }
      ]
    })
    // Unauthorized stranger mentioning APP_A in an unlisted group still gets refused with notice.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_stranger_mention',
      chatId: 'oc_unlisted_grp',
      chatType: 'group',
      threadId: 'omt_unlisted',
      rootId: 'om_u_root',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 hello' }),
      senderOpenId: 'ou_stranger',
      senderType: 'user',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
    })
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ appId: APP_A, sender: 'ou_stranger' })

    // DMs (plain and DM topic) and main-chat quote replies + stop word do not regress.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_dm_plain',
      chatId: 'oc_dm_ada',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'dm check' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_dm_topic',
      chatId: 'oc_dm_ada',
      chatType: 'p2p',
      threadId: 'omt_dm_1',
      rootId: 'om_dm_plain',
      msgType: 'text',
      content: JSON.stringify({ text: 'dm topic check' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_main_quote',
      chatId: 'oc_grp_topic',
      chatType: 'group',
      rootId: 'om_stream_root',
      parentId: 'om_bot_reply',
      msgType: 'text',
      content: JSON.stringify({ text: 'continue in main chat' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    for (const [messageId, text] of [
      ['om_main_stop', 'stop'],
      ['om_main_stop_zh', '停止']
    ] as const) {
      await router.handleMessage({
        appId: APP_A,
        messageId,
        chatId: 'oc_grp_topic',
        chatType: 'group',
        rootId: 'om_stream_root',
        parentId: 'om_bot_reply',
        msgType: 'text',
        content: JSON.stringify({ text }),
        senderOpenId: 'ou_owner_ada',
        senderType: 'user',
        mentions: []
      })
    }

    expect(routed.map((m) => m.event.messageId)).toEqual([
      'om_default_off',
      'om_default_off_stop',
      'om_default_off_quote_stop',
      'om_app_b_unmentioned',
      'om_mentioned_owner',
      'om_mentioned_with_other',
      'om_dm_plain',
      'om_dm_topic',
      'om_main_quote'
    ])
    expect(stops).toEqual([
      { appId: APP_A, externalId: larkConversationExternalId(APP_A, 'om_stream_root') },
      { appId: APP_A, externalId: larkConversationExternalId(APP_A, 'om_stream_root') }
    ])

    // Card Stop button in the group topic still works for authorized users.
    const stopCard = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status_card',
      openChatId: 'oc_grp_topic',
      actionValue: {
        action: 'stop',
        externalId: larkConversationExternalId(APP_A, 'omt_followed')
      }
    })
    expect(stopCard).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(stops).toHaveLength(3)
  })
})
