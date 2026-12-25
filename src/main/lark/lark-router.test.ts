import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { LarkAppCredential } from './lark-credential-store'
import { isNormalLarkGroupMetadata, LarkChatModeCache } from './lark-chat-mode'
import { LarkApiError } from './lark-http-transport'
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
      members?: {
        id: string
        name: string
        source: 'lark'
        workspaceId?: string
        kind?: 'app' | 'role' | 'group'
      }[]
    }
  ) {
    const stateStore = new LarkStateStore(':memory:')
    stores.push(stateStore)
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: botOverrides?.paused ?? false,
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
      isMessageGone: async (ev) => ev.messageId === 'om_grp_recalled',
      onAuthorizedMessage: async (msg) => void routed.push(msg),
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
        text: 'Only the owner or invited people can ask Scout.'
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
      toast: { type: 'warning', content: 'Only authorized members can stop Scout.' }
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
      text: 'Only the owner or invited people can ask Scout.'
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
      toast: { type: 'warning', content: 'Only authorized members can stop Scout.' }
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
      toast: { type: 'warning', content: 'Only authorized members can answer Scout.' }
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

  it('triggers normal-group human main-chat regex rules without mislabeling as @, enforcing permissions, isolation, dedup/simultaneous @, and edit/clear', async () => {
    const stateStore = new LarkStateStore(':memory:')
    stores.push(stateStore)
    const apps = [
      makeApp({ appId: APP_A, botOpenId: 'ou_bot_scout' }),
      makeApp({ appId: APP_B, botOpenId: 'ou_bot_b' })
    ]
    let bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: false,
      larkApps: [
        { appId: APP_A, region: 'feishu' },
        { appId: APP_B, region: 'feishu' }
      ],
      members: [
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_A },
        {
          id: 'oc_grp_listed',
          name: 'Release Oncall',
          source: 'lark',
          workspaceId: APP_A,
          kind: 'group'
        }
      ]
    })
    const routed: LarkRoutedMessage[] = []
    const notices: { appId: string; sender: string; text: string }[] = []
    const stops: { appId: string; externalId: string }[] = []
    const topicGroups = new Set<string>(['oc_grp_topic'])
    const router = new LarkRouter({
      stateStore,
      getApp: (id) => apps.find((a) => a.appId === id) ?? null,
      getBot: (id) => (id === bot.id ? bot : null),
      isNormalGroup: async (_appId, chatId) => !topicGroups.has(chatId),
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async (app, ev, text) =>
        void notices.push({ appId: app.appId, sender: ev.senderOpenId, text }),
      onStopRequested: async (appId, externalId) => {
        stops.push({ appId, externalId })
        return true
      },
      now: () => 1_700_000_000_000
    })

    // 1) Default disabled: unmentioned matching text is ignored while @mention works.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_default_off',
      chatId: 'oc_grp_listed',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '告警：线上 500' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(0)

    // Enable regex rules for listed group, unlisted group (owner/Sam only), and a topic group.
    bot = {
      ...bot,
      larkGroupRegexTriggers: [
        {
          appId: APP_A,
          chatId: 'oc_grp_listed',
          enabled: true,
          pattern: '^(告警|故障|oncall\\b)'
        },
        {
          appId: APP_A,
          chatId: 'oc_grp_unlisted',
          enabled: true,
          pattern: '^(告警|故障|oncall\\b)'
        },
        {
          appId: APP_A,
          chatId: 'oc_grp_topic',
          enabled: true,
          pattern: '^(告警|故障|oncall\\b)'
        }
      ]
    }

    // 2) Authorized human messages (owner, invited Sam, group-only Nora) match text & post without mentionedBot=true.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_regex_owner',
      chatId: 'oc_grp_unlisted',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '告警：API 延迟飙升' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_regex_nora_post',
      chatId: 'oc_grp_listed',
      chatType: 'group',
      msgType: 'post',
      content: JSON.stringify({
        title: 'ONCALL',
        content: [[{ tag: 'text', text: 'check staging build' }]]
      }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(2)
    expect(routed[0]).toMatchObject({
      role: 'owner',
      isGroup: true,
      regexTriggered: true,
      text: '告警：API 延迟飙升'
    })
    expect(routed[0]?.mentionedBot).toBeUndefined()
    expect(routed[1]).toMatchObject({
      role: 'member',
      isGroup: true,
      regexTriggered: true
    })
    expect(routed[1]?.mentionedBot).toBeUndefined()
    expect(routed[1]?.event.senderOpenId).toBe('ou_group_only_nora')

    // 3) Group-only member Nora still cannot Stop cards or answer approval prompts.
    const noraStop = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_group_only_nora',
      openMessageId: 'om_status',
      openChatId: 'oc_grp_listed',
      actionValue: {
        action: 'stop',
        externalId: larkConversationExternalId(APP_A, 'omt_om_regex_nora_post')
      }
    })
    expect(noraStop).toEqual({
      toast: { type: 'warning', content: 'Only authorized members can stop Scout.' }
    })
    const noraAnswer = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_group_only_nora',
      openMessageId: 'om_rx_prompt',
      openChatId: 'oc_grp_listed',
      actionValue: { action: 'answer', optionId: 'allow' }
    })
    expect(noraAnswer).toEqual({
      toast: { type: 'warning', content: 'Only authorized members can answer Scout.' }
    })
    expect(stops).toHaveLength(0)

    const textMsg = (
      messageId: string,
      text: string,
      over: Partial<Parameters<typeof router.handleMessage>[0]> = {}
    ) => ({
      appId: APP_A,
      messageId,
      chatId: 'oc_grp_listed',
      chatType: 'group' as const,
      msgType: 'text',
      content: JSON.stringify({ text }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user' as const,
      mentions: [],
      ...over
    })

    // 4) Unauthorized stranger matching regex in unlisted group is silently ignored (NO refusal notice).
    await router.handleMessage(
      textMsg('om_stranger_regex', '告警：谁能看下', {
        chatId: 'oc_grp_unlisted',
        senderOpenId: 'ou_stranger_bob'
      })
    )
    expect(routed).toHaveLength(2)
    expect(notices).toHaveLength(0)

    // 5) Bot sender, self-bot, other group, other app, topic group, untracked thread, and unmatched text are ignored.
    const ignoredEvents = [
      textMsg('om_bot_loop', '告警：bot', { senderOpenId: 'ou_other_bot', senderType: 'app' }),
      textMsg('om_self_bot', '告警：self', { senderOpenId: 'ou_bot_scout' }),
      textMsg('om_other_group', '告警：other group', { chatId: 'oc_grp_other' }),
      textMsg('om_other_app', '告警：other app', { appId: APP_B }),
      textMsg('om_topic_group', '告警：topic group', { chatId: 'oc_grp_topic' }),
      textMsg('om_in_thread', '告警：thread', { threadId: 'omt_untracked', rootId: 'om_root_0' }),
      textMsg('om_unmatched', '今天一切正常，没有告警')
    ]
    for (const ev of ignoredEvents) {
      await router.handleMessage(ev)
    }
    expect(routed).toHaveLength(2)
    expect(notices).toHaveLength(0)

    // 6) Paused bot silently ignores unmentioned regex match without posting a paused notice.
    bot = { ...bot, paused: true }
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_paused_regex',
      chatId: 'oc_grp_listed',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '告警：paused' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(2)
    expect(notices).toHaveLength(0)
    bot = { ...bot, paused: false }

    // 7) Simultaneous @mention + regex match wakes ONCE as a real @mention (not regexTriggered).
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_both_at_and_regex',
      chatId: 'oc_grp_listed',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 告警：同时命中' }),
      senderOpenId: 'ou_group_only_nora',
      senderType: 'user',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
    })
    expect(routed).toHaveLength(3)
    expect(routed[2]).toMatchObject({
      role: 'member',
      isGroup: true,
      mentionedBot: true,
      text: '告警：同时命中'
    })
    expect(routed[2]?.regexTriggered).toBeUndefined()

    // 8) roleNow revokes a queued regex-triggered turn if the rule is disabled/edited/cleared.
    expect(router.roleNow(routed[1]!)).toBe('member')
    bot = { ...bot, larkGroupRegexTriggers: undefined }
    expect(router.roleNow(routed[1]!)).toBeNull()

    await router.handleMessage(textMsg('om_after_clear', '告警：cleared'))
    expect(routed).toHaveLength(3)

    // 9) Chat-mode metadata guard, stale in-flight invalidation, and transient error dedup release.
    expect(isNormalLarkGroupMetadata({})).toBe(false)
    expect(isNormalLarkGroupMetadata({ chatMode: 'group' })).toBe(false)
    expect(isNormalLarkGroupMetadata({ chatMode: 'group', groupMessageType: 'thread' })).toBe(false)
    expect(isNormalLarkGroupMetadata({ chatMode: 'group', groupMessageType: 'chat' })).toBe(true)

    const cache = new LarkChatModeCache()
    let releaseStale!: (v: { data: Record<string, string> }) => void
    let callNum = 0
    const fakeClient = {
      authedGet: () => {
        callNum += 1
        if (callNum === 1) {
          return new Promise<{ data: Record<string, string> }>((r) => {
            releaseStale = r
          })
        }
        return Promise.resolve({ data: { chat_mode: 'group', group_message_type: 'chat' } })
      }
    }
    const staleReq = cache.checkNormalGroup(() => fakeClient, APP_A, 'oc_race')
    cache.clearApp(APP_A)
    expect(await cache.checkNormalGroup(() => fakeClient, APP_A, 'oc_race')).toBe('normal')
    releaseStale({ data: { chat_mode: 'topic' } })
    expect(await staleReq).toBe('transient_error')
    expect(await cache.checkNormalGroup(() => fakeClient, APP_A, 'oc_race')).toBe('normal')
    expect(callNum).toBe(2)

    // Transient REST error fails closed AND releases seen-message dedup so redelivery can retry.
    const transientClient = {
      authedGet: () =>
        Promise.reject(
          new LarkApiError({ httpStatus: 503, code: null, apiMessage: 'unavailable', path: '' })
        )
    }
    expect(await cache.checkNormalGroup(() => transientClient, APP_A, 'oc_err')).toBe(
      'transient_error'
    )
    let modeResult: 'transient_error' | 'normal' = 'transient_error'
    bot = {
      ...bot,
      larkGroupRegexTriggers: [
        { appId: APP_A, chatId: 'oc_grp_listed', enabled: true, pattern: '^告警' }
      ]
    }
    const appA = makeApp({ appId: APP_A, botOpenId: 'ou_bot_scout' })
    const transientRouter = new LarkRouter({
      stateStore,
      getApp: (id) => (id === APP_A ? appA : null),
      getBot: () => bot,
      isNormalGroup: async () => modeResult,
      onAuthorizedMessage: async (m) => void routed.push(m),
      sendNotice: async () => true
    })
    expect(stateStore.markMessageSeen(APP_A, 'om_retry_1', 1_700_000_000_000)).toBe(true)
    await transientRouter.handleMessage(textMsg('om_retry_1', '告警：transient'))
    expect(routed).toHaveLength(3)
    // Seen mark was forgotten, so redelivery after REST recovers succeeds once.
    expect(stateStore.markMessageSeen(APP_A, 'om_retry_1', 1_700_000_001_000)).toBe(true)
    modeResult = 'normal'
    await transientRouter.handleMessage(textMsg('om_retry_1', '告警：transient'))
    expect(routed).toHaveLength(4)
  })
})
