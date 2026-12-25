import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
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

  it('ignores unmentioned top-level group messages even from the owner', async () => {
    const { router, routed } = setup([makeApp({ appId: APP_A })])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_top_chatter',
      chatId: 'oc_grp',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'lunch at noon?' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(0)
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

  it.each(['admission', 'save'])(
    'does not confirm a command after reinstall during %s',
    async (phase) => {
      const apps = [makeApp({ installationId: 'original' })]
      const { router, stateStore, notices } = setup(apps)
      const replaceApp = () => {
        apps[0] = makeApp({ installationId: 'replacement' })
      }
      if (phase === 'save') {
        const save = stateStore.setGroupReplyMode.bind(stateStore)
        vi.spyOn(stateStore, 'setGroupReplyMode').mockImplementationOnce((group, mode) => {
          const writing = save(group, mode)
          replaceApp()
          return writing
        })
      }
      const pending = router.handleMessage({
        appId: APP_A,
        messageId: 'om_pending',
        chatId: 'oc_grp_1',
        chatType: 'group',
        msgType: 'text',
        content: JSON.stringify({ text: '@_user_1 /replymode thread' }),
        senderOpenId: 'ou_owner_ada',
        senderType: 'user',
        mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
      })
      if (phase === 'admission') {
        replaceApp()
      }
      await pending
      expect(stateStore.prefersThread(APP_A, 'oc_grp_1', 'original')).toBe(phase === 'save')
      expect(stateStore.prefersThread(APP_A, 'oc_grp_1', 'replacement')).toBe(false)
      expect(notices).toHaveLength(0)
    }
  )

  it('preserves quoted teammate context through a reply mode change', async () => {
    const { router, stateStore, routed } = setup([makeApp({})])
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'om_root',
      rootMessageId: 'om_root',
      chatId: 'oc_grp_1',
      botId: 'bot-scout',
      quoteReply: true
    })
    const send = (messageId: string, text: string, mentioned = true) =>
      router.handleMessage({
        appId: APP_A,
        messageId,
        chatId: 'oc_grp_1',
        chatType: 'group',
        rootId: 'om_root',
        msgType: 'text',
        content: JSON.stringify({ text: mentioned ? `@_user_1 ${text}` : text }),
        senderOpenId: mentioned ? 'ou_owner_ada' : 'ou_teammate_lin',
        senderType: 'user',
        mentions: mentioned ? [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }] : []
      })
    await send('om_line', 'deploy finished', false)
    await send('om_command', '/replymode thread')
    expect(stateStore.prefersThread(APP_A, 'oc_grp_1')).toBe(true)
    await send('om_question', 'check staging')
    expect(routed).toHaveLength(1)
    expect(routed[0]?.teammateContext).toEqual([
      { userId: 'ou_teammate_lin', text: 'deploy finished' }
    ])
  })

  it('keeps buffered teammate context when an authorized member sends a sticker in a group thread', async () => {
    const { router, stateStore, routed, notes } = setup([makeApp({ appId: APP_A })])
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_thread_1',
      rootMessageId: 'om_root_1',
      chatId: 'oc_grp_1',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })

    // Non-member teammate comment is buffered for the next authorized ask.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_mate_1',
      chatId: 'oc_grp_1',
      chatType: 'group',
      threadId: 'omt_thread_1',
      rootId: 'om_root_1',
      msgType: 'text',
      content: JSON.stringify({ text: 'staging deploy finished at 10:05' }),
      senderOpenId: 'ou_teammate_lin',
      senderType: 'user',
      mentions: []
    })

    // Sticker posts the unsupported note without dispatching a turn or clearing buffered context.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_sticker_1',
      chatId: 'oc_grp_1',
      chatType: 'group',
      threadId: 'omt_thread_1',
      rootId: 'om_root_1',
      msgType: 'sticker',
      content: JSON.stringify({ file_key: 'file_v2_sticker' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(0)
    expect(notes).toEqual([
      {
        appId: APP_A,
        sender: 'ou_member_sam',
        text: 'Skipped unsupported attachment (images, documents, audio, and video are supported).'
      }
    ])

    // Next real question still receives the teammate's buffered line.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_ask_1',
      chatId: 'oc_grp_1',
      chatType: 'group',
      threadId: 'omt_thread_1',
      rootId: 'om_root_1',
      msgType: 'text',
      content: JSON.stringify({ text: 'check staging health' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(1)
    expect(routed[0]!.teammateContext).toEqual([
      { userId: 'ou_teammate_lin', text: 'staging deploy finished at 10:05' }
    ])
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

    await router.handleMessage({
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
    })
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

  it('in a bound topic, ignores messages mentioning another bot while admitting self-mentions, plain replies, and @all', async () => {
    const { router, stateStore, routed } = setup([
      makeApp({ appId: APP_A, botOpenId: 'ou_bot_scout' })
    ])
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_shared_1',
      rootMessageId: 'om_root_shared',
      chatId: 'oc_grp_shared',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })

    const topicMsg = (
      messageId: string,
      text: string,
      mentions: { key: string; openId?: string; name?: string }[]
    ) => ({
      appId: APP_A,
      messageId,
      chatId: 'oc_grp_shared',
      chatType: 'group',
      threadId: 'omt_shared_1',
      rootId: 'om_root_shared',
      msgType: 'text',
      content: JSON.stringify({ text }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions
    })

    // Mentioning only another bot (leading or trailing) -> ignored.
    await router.handleMessage(
      topicMsg('om_other_lead', '@_user_1 summarize the release', [
        { key: '@_user_1', openId: 'ou_bot_pip', name: 'Pip' }
      ])
    )
    await router.handleMessage(
      topicMsg('om_other_trail', 'summarize the release @_user_1', [
        { key: '@_user_1', openId: 'ou_bot_pip', name: 'Pip' }
      ])
    )
    expect(routed).toHaveLength(0)

    // Mentioning this bot (even alongside another bot) -> admitted with other bot name resolved.
    await router.handleMessage(
      topicMsg('om_self_and_other', '@_user_1 coordinate with @_user_2', [
        { key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' },
        { key: '@_user_2', openId: 'ou_bot_pip', name: 'Pip' }
      ])
    )
    expect(routed).toHaveLength(1)
    expect(routed[0]).toMatchObject({
      mentionedBot: true,
      text: 'coordinate with @Pip'
    })

    // Plain reply with no mention -> admitted.
    await router.handleMessage(topicMsg('om_plain', 'sounds good, keep going', []))
    expect(routed).toHaveLength(2)
    expect(routed[1]).toMatchObject({
      mentionedBot: false,
      text: 'sounds good, keep going'
    })

    // Broadcast @all -> admitted and @all text left intact.
    await router.handleMessage(
      topicMsg('om_all', '@all status update?', [{ key: '@all', openId: 'all', name: 'All' }])
    )
    expect(routed).toHaveLength(3)
    expect(routed[2]).toMatchObject({
      mentionedBot: false,
      text: '@all status update?'
    })
  })

  it('keeps admitting bound-topic mentions when botOpenId is unavailable on the credential', async () => {
    const { router, stateStore, routed } = setup([makeApp({ appId: APP_A, botOpenId: undefined })])
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_missing_id',
      rootMessageId: 'om_root_missing_id',
      chatId: 'oc_grp_missing_id',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_self_no_bot_open_id',
      chatId: 'oc_grp_missing_id',
      chatType: 'group',
      threadId: 'omt_missing_id',
      rootId: 'om_root_missing_id',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 check logs' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }]
    })

    expect(routed).toHaveLength(1)
    expect(routed[0]).toMatchObject({
      mentionedBot: false,
      text: '@Scout check logs'
    })
  })
})
