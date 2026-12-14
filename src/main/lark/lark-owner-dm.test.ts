// A bot posting to its paired owner's Feishu/Lark DM first: `orca feishu post` and a Feishu result
// destination. Real host, real bridge delivery and the repo's fake Lark server prove the destination.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { larkOwnerDmRefusalLine } from '../../shared/connector-bot-lark-contract'
import type {
  ExternalConversationLink,
  ExternalConversationOpener
} from '../../shared/connectors/external-conversation-link'
import { makeTestBot } from '../bots/bot.test-fixture'
import { runtimeFeishuResult } from '../bots/bot-run-result-feishu'
import type { BotRunDeliveryDependencies } from '../bots/bot-run-results'
import { deliverBotRunResult } from '../bots/bot-run-results'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkOwnerPostUuid } from './lark-owner-dm'
import { larkConversationExternalId } from './lark-message-text'
import { saveAndConnectLarkApp } from './lark-setup-service'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const BOT_ID = 'bot-scout'
const OWNER_OPEN_ID = 'ou_owner_ada'
const MEMBER_OPEN_ID = 'ou_member_sam'
const OWNER_DM = 'oc_dm_ada'
const MEMBER_DM = 'oc_dm_sam'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const APP_B = 'cli_b1b2c3d4e5f60002'
const OWNER_B = 'ou_owner_bea'
const OWNER_DM_B = 'oc_dm_bea'

function makeFakeSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const links = new Map<string, ExternalConversationLink>()
  const starts: { externalId: string; prompt: string }[] = []
  const sends: { externalId: string; text: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods the bridge and the owner post call.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) => {
      const link = links.get(key.externalId)
      return link ? { worktreeId: 'folder:scout', sessionId: link.sessionId } : null
    },
    linkForSession: (sessionId: string) =>
      [...links.values()].find((link) => link.sessionId === sessionId),
    start: async (
      _host: unknown,
      key: { externalId: string },
      _id: string,
      input: { prompt: string }
    ) => {
      starts.push({ externalId: key.externalId, prompt: input.prompt })
      links.set(key.externalId, {
        source: 'lark',
        externalId: key.externalId,
        sessionId: `sess_${starts.length}`,
        agent: 'claude',
        paneKey: `pane:${starts.length}`,
        bot: { kind: 'bot-chat', botId: BOT_ID },
        opener: { role: 'owner', dm: true, openId: OWNER_OPEN_ID },
        createdAt: 1
      })
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      _id: string,
      msg: { text: string }
    ) => {
      sends.push({ externalId: key.externalId, text: msg.text })
      return { outcome: 'accepted' as const }
    },
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  return { seam, links, starts, sends }
}

function dmLink(externalId: string, opener: ExternalConversationOpener): ExternalConversationLink {
  return {
    source: 'lark',
    externalId,
    sessionId: `sess_${externalId}`,
    agent: 'claude',
    paneKey: `pane:${externalId}`,
    bot: { kind: 'bot-chat', botId: BOT_ID },
    opener,
    createdAt: 1
  }
}

describe('a bot that messages its paired owner on Feishu first', () => {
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

  async function createHarness(
    options: {
      paired?: boolean
      ownerChatId?: string
      noSeam?: boolean
      /** The bot is bound to a second app, with its own paired owner and DM. */
      multiApp?: boolean
    } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-owner-dm-test-'))
    dirs.push(dir)
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await server.start()
    servers.push(server)

    if (options.multiApp) {
      server.registerApp({
        appId: APP_B,
        appSecret: 'sec_scout_2',
        botOpenId: 'ou_bot_scout_two',
        botName: 'Scout Two'
      })
    }
    const bots: Bot[] = [
      makeTestBot({
        id: BOT_ID,
        name: 'Scout',
        larkApps: options.multiApp
          ? [
              { appId: APP, region: 'lark' },
              { appId: APP_B, region: 'lark' }
            ]
          : [{ appId: APP, region: 'lark' }],
        members: [{ id: MEMBER_OPEN_ID, name: 'Sam', source: 'lark', workspaceId: APP }]
      })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeFakeSeam()
    await credStore.saveApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: BOT_ID,
      ...(options.paired === false ? {} : { ownerOpenId: OWNER_OPEN_ID }),
      ...(options.ownerChatId ? { ownerChatId: options.ownerChatId } : {}),
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    if (options.multiApp) {
      await credStore.saveApp({
        appId: APP_B,
        appSecret: 'sec_scout_2',
        region: 'lark',
        botId: BOT_ID,
        ownerOpenId: OWNER_B,
        ownerChatId: OWNER_DM_B,
        botOpenId: 'ou_bot_scout_two',
        botName: 'Scout Two'
      })
    }
    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => (options.noSeam ? null : fake.seam),
      host: () => ({}),
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => 1_700_000_000_000,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP)
    return { dir, server, service, credStore, fake, bots }
  }

  const ownerMessages = (server: FakeLarkServer) =>
    server.ops.filter((op) => op.kind === 'send' && op.content?.includes('Owner message'))

  async function ownerSays(
    server: FakeLarkServer,
    messageId: string,
    chatId: string,
    text: string
  ) {
    await server.pushEvent(APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: messageId,
        chat_id: chatId,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text })
      }
    })
  }

  it('posts right after pairing and the owner’s reply continues that same chat', async () => {
    const { server, service, credStore, fake } = await createHarness({ paired: false })
    const code = service.router.getActivePairingCode(APP)
    expect(code).toBeTruthy()
    // The pairing DM is p2p, so that chat is the owner's DM from then on.
    await ownerSays(server, 'om_pair', OWNER_DM, `pair ${code}`)
    await vi.waitFor(async () => expect((await credStore.getApp(APP))?.ownerChatId).toBe(OWNER_DM))

    const posted = await service.postToBotOwner({
      botId: BOT_ID,
      text: 'Owner message: the nightly check is green.'
    })
    expect(posted).toEqual({ ok: true, appId: APP, chatId: OWNER_DM })
    await vi.waitFor(() => expect(ownerMessages(server).length).toBeGreaterThan(0))
    const op = ownerMessages(server).at(-1)!
    expect(op.receiveIdType).toBe('chat_id')
    expect(op.targetId).toBe(OWNER_DM)

    // The owner answers in that DM: the reply reaches the chat this DM now is, not another one.
    await ownerSays(server, 'om_reply', OWNER_DM, 'Thanks, keep watching.')
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect(fake.starts[0]!.externalId).toBe(larkConversationExternalId(APP, OWNER_DM))
    expect(fake.links.get(larkConversationExternalId(APP, OWNER_DM))?.opener?.role).toBe('owner')

    // The next owner message continues that same linked chat instead of starting another.
    await ownerSays(server, 'om_reply_2', OWNER_DM, 'And again.')
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1))
    expect(fake.sends[0]!.externalId).toBe(larkConversationExternalId(APP, OWNER_DM))

    // A second proactive post, with the DM now bound to that chat, still lands in it by chat_id.
    const again = await service.postToBotOwner({
      botId: BOT_ID,
      text: 'Owner message: still green.'
    })
    expect(again).toEqual({ ok: true, appId: APP, chatId: OWNER_DM })
    expect(ownerMessages(server).at(-1)?.targetId).toBe(OWNER_DM)
  })

  it('uses the owner’s open_id when an app paired before ownerChatId existed, then keeps the chat it returned', async () => {
    const { server, service, credStore } = await createHarness()
    const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: hello.' })
    expect(posted.ok).toBe(true)
    const op = ownerMessages(server).at(-1)!
    expect(op.receiveIdType).toBe('open_id')
    expect(op.targetId).toBe(OWNER_OPEN_ID)
    // Lark opened the owner's own p2p chat; the reply will land there, and later posts use its id.
    expect((await credStore.getApp(APP))?.ownerChatId).toBe(`oc_p2p_${OWNER_OPEN_ID}`)
  })

  it('refuses a stored chat that no longer resolves to the credential owner', async () => {
    const { server, service, fake } = await createHarness({ ownerChatId: OWNER_DM })
    // The bot's shared Chat took a member's DM: that link is not the owner's any more.
    fake.links.set(
      larkConversationExternalId(APP, OWNER_DM),
      dmLink(larkConversationExternalId(APP, OWNER_DM), {
        role: 'member',
        dm: true,
        openId: MEMBER_OPEN_ID
      })
    )
    const before = ownerMessages(server).length
    const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: nope.' })
    expect(posted).toEqual({ ok: false, refusal: 'not_owner_dm' })
    expect(ownerMessages(server)).toHaveLength(before)
    // A run in that conversation is not the owner's DM either, so it is not where the mirror posts.
    expect(service.ownerDmSession(`sess_${larkConversationExternalId(APP, OWNER_DM)}`)).toBe(false)
  })

  it('never sends to a member’s DM and a member DM never becomes the stored destination', async () => {
    const { server, service, credStore, fake } = await createHarness()
    await server.pushEvent(APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: MEMBER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_member',
        chat_id: MEMBER_DM,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hi from Sam' })
      }
    })
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect(fake.starts[0]!.externalId).toBe(larkConversationExternalId(APP, MEMBER_DM))
    expect((await credStore.getApp(APP))?.ownerChatId).toBeUndefined()

    const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: to Ada.' })
    expect(posted.ok).toBe(true)
    const op = ownerMessages(server).at(-1)!
    expect(op.targetId).toBe(OWNER_OPEN_ID)
    expect(op.targetId).not.toBe(MEMBER_DM)
  })

  it('refuses a destination that is not the paired owner', async () => {
    const { server, service } = await createHarness({ ownerChatId: OWNER_DM })
    const before = ownerMessages(server).length
    const posted = await service.postToBotOwner({
      botId: BOT_ID,
      text: 'Owner message: wrong person.',
      to: `@${MEMBER_OPEN_ID}`
    })
    expect(posted).toEqual({ ok: false, refusal: 'not_owner' })
    expect(ownerMessages(server)).toHaveLength(before)
  })

  it('refuses an app with no paired owner', async () => {
    const { server, service } = await createHarness({ paired: false })
    const before = ownerMessages(server).length
    const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: hi.' })
    expect(posted).toEqual({ ok: false, refusal: 'not_paired' })
    expect(ownerMessages(server)).toHaveLength(before)
  })

  it('delivers an automation run’s result to that DM with --results-to feishu', async () => {
    const { server, service } = await createHarness({ ownerChatId: OWNER_DM })
    const notes: { noteId: string; text: string }[] = []
    // The real result delivery: it proves the destination and the run's stable uuid on the host.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delivery reads only these deps.
    const deps = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeFeishuResult reads only runtime.larkHost.
      ...runtimeFeishuResult({ larkHost: service } as unknown as OrcaRuntimeService),
      noteToRun: async (_sessionId: string, noteId: string, text: string) => {
        notes.push({ noteId, text })
      }
    } as unknown as BotRunDeliveryDependencies

    const completion = await deliverBotRunResult(deps, {
      automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
      run: { id: 'run-1', trigger: 'scheduled' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads id, name, agent and larkApps.
      bot: {
        id: BOT_ID,
        name: 'Scout',
        agent: 'claude',
        larkApps: [{ appId: APP, region: 'lark' }]
      } as unknown as Bot,
      target: { runsIn: 'new', resultsTo: 'feishu', letBotReact: false },
      sessionId: 'chat-run-1',
      ended: { outcome: 'success', message: 'Owner message: nightly check is green.' }
    })

    expect(completion.error).toBeUndefined()
    expect(notes).toEqual([])
    const op = ownerMessages(server).at(-1)!
    expect(op.targetId).toBe(OWNER_DM)
    // The uuid the post carried is the run's, wrapped by the real delivery (bot-run-result-feishu.ts).
    expect(op.uuid).toBe(larkOwnerPostUuid('run-result:run-1'))
  })

  it('refuses a stored chat when external conversations are not installed', async () => {
    const { server, service } = await createHarness({ ownerChatId: OWNER_DM, noSeam: true })
    const before = ownerMessages(server).length
    const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: no gate.' })
    expect(posted).toEqual({ ok: false, refusal: 'not_owner_dm' })
    expect(ownerMessages(server)).toHaveLength(before)
  })

  it.each([230034, 230002, 232009])(
    'forgets a chat Lark answered %i for, and sends once more to the open_id',
    async (code) => {
      const { server, service, credStore } = await createHarness({ ownerChatId: OWNER_DM })
      // 230034 is an invalid receive_id, 232009 a dissolved chat, 230002 a bot no longer in it.
      server.registerApp({
        appId: APP,
        appSecret: 'sec_scout_1',
        botOpenId: 'ou_bot_scout',
        botName: 'Scout',
        chatSendCodes: { [OWNER_DM]: code }
      })
      const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: healed.' })
      expect(posted).toEqual({ ok: true, appId: APP, chatId: `oc_p2p_${OWNER_OPEN_ID}` })
      const healed = ownerMessages(server).at(-1)!
      expect(healed.receiveIdType).toBe('open_id')
      expect(healed.targetId).toBe(OWNER_OPEN_ID)
      expect((await credStore.getApp(APP))?.ownerChatId).toBe(`oc_p2p_${OWNER_OPEN_ID}`)

      // The chat the retry learned is used next time, so the heal costs one open_id send.
      await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: again.' })
      const next = ownerMessages(server).at(-1)!
      expect(next.receiveIdType).toBe('chat_id')
      expect(next.targetId).toBe(`oc_p2p_${OWNER_OPEN_ID}`)
    }
  )

  it('keeps the chat and sends nothing more when Lark refuses the request itself (230001)', async () => {
    const { server, service, credStore } = await createHarness({ ownerChatId: OWNER_DM })
    // 230001 is a generic parameter error, so the chat id may still be good: no clear, no resend.
    server.registerApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      chatSendCodes: { [OWNER_DM]: 230001 }
    })
    const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: refused.' })
    expect(posted).toMatchObject({ ok: false, refusal: 'send_failed' })
    expect(ownerMessages(server)).toHaveLength(0)
    expect((await credStore.getApp(APP))?.ownerChatId).toBe(OWNER_DM)
  })

  it('drops the learned chat when the app is saved for a different owner, and keeps it for the same one', async () => {
    const { service, credStore } = await createHarness({ ownerChatId: OWNER_DM })
    const updateBotRecord = vi.fn().mockResolvedValue(undefined)
    const saveFor = (ownerOpenId: string) =>
      saveAndConnectLarkApp(service, updateBotRecord, {
        botId: BOT_ID,
        appId: APP,
        appSecret: 'sec_scout_1',
        region: 'lark',
        ownerOpenId
      })

    expect((await saveFor(OWNER_OPEN_ID)).status).toBe('connected')
    expect((await credStore.getApp(APP))?.ownerChatId).toBe(OWNER_DM)

    expect((await saveFor('ou_owner_bea')).status).toBe('connected')
    expect((await credStore.getApp(APP))?.ownerChatId).toBeUndefined()
  })

  describe('a bot bound to more than one Feishu/Lark app', () => {
    const sends = (server: FakeLarkServer) => server.ops.filter((op) => op.kind === 'send')
    const assertRefusalNamesStaleApp = (
      posted: Awaited<ReturnType<LarkHostService['postToBotOwner']>>,
      stale: string,
      bound: string[]
    ): void => {
      expect(posted).toEqual({
        ok: false,
        refusal: 'preferred_app_unavailable',
        appIds: bound,
        staleAppId: stale
      })
    }

    it('refuses without guessing when no app is preferred, and sends nothing', async () => {
      const { server, service } = await createHarness({ multiApp: true })
      const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: which?' })
      expect(posted).toEqual({ ok: false, refusal: 'app_ambiguous', appIds: [APP, APP_B] })
      expect(sends(server)).toHaveLength(0)
    })

    it('posts through the preferred app, not the first one', async () => {
      const { server, service, bots } = await createHarness({ multiApp: true })
      bots[0]!.preferredLarkAppId = APP_B
      const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: from B.' })
      expect(posted).toEqual({ ok: true, appId: APP_B, chatId: OWNER_DM_B })
      const op = sends(server).at(-1)!
      expect(op.targetId).toBe(OWNER_DM_B)
      expect(op.receiveIdType).toBe('chat_id')
    })

    it('lets an explicitly named app win over the preferred one', async () => {
      const { server, service, bots } = await createHarness({
        multiApp: true,
        ownerChatId: OWNER_DM
      })
      bots[0]!.preferredLarkAppId = APP_B
      const posted = await service.postToBotOwner({
        botId: BOT_ID,
        text: 'Owner message: from A by name.',
        appId: APP
      })
      expect(posted).toEqual({ ok: true, appId: APP, chatId: OWNER_DM })
      expect(sends(server).at(-1)!.targetId).toBe(OWNER_DM)
    })

    it('refuses an app the bot is not bound to, even when another is preferred', async () => {
      const { server, service, bots } = await createHarness({ multiApp: true })
      bots[0]!.preferredLarkAppId = APP_B
      const before = sends(server).length
      const posted = await service.postToBotOwner({
        botId: BOT_ID,
        text: 'Owner message: unknown app.',
        appId: 'cli_cccccccccccccccc'
      })
      expect(posted).toEqual({ ok: false, refusal: 'app_not_found', appIds: [APP, APP_B] })
      expect(sends(server)).toHaveLength(before)
    })

    it('refuses after the preferred app is removed instead of posting through the other one', async () => {
      const { server, service, bots } = await createHarness({ multiApp: true })
      bots[0]!.preferredLarkAppId = APP_B
      // The app was removed while another stayed bound: its preference is now stale, not a hint.
      bots[0]!.larkApps = [{ appId: APP, region: 'lark' }]
      const before = sends(server).length
      const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: stale.' })
      expect(posted).toEqual({
        ok: false,
        refusal: 'preferred_app_unavailable',
        appIds: [APP],
        staleAppId: APP_B
      })
      expect(sends(server)).toHaveLength(before)
    })

    it('names the removed preferred app, never the one still connected, in the refusal', async () => {
      const { server, service, bots } = await createHarness({ multiApp: true })
      bots[0]!.preferredLarkAppId = APP_B
      bots[0]!.larkApps = [{ appId: APP, region: 'lark' }]
      const before = sends(server).length
      const posted = await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: stale.' })
      assertRefusalNamesStaleApp(posted, APP_B, [APP])
      expect(sends(server)).toHaveLength(before)

      // What a person finally reads (CLI error, and the run's note) must point at the removed app.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper above already proved the refusal shape.
      const line = larkOwnerDmRefusalLine(posted as Extract<typeof posted, { ok: false }>)
      expect(line).toContain(`(${APP_B})`)
      expect(line).not.toContain(`(${APP})`)
      expect(line).toContain('Choose a preferred app')
    })

    it('names the preferred app whose credentials went missing, not the other bound one', async () => {
      const { server, service, credStore, bots } = await createHarness({ multiApp: true })
      bots[0]!.preferredLarkAppId = APP_B
      await credStore.deleteApp(APP_B)
      const before = sends(server).length
      const posted = await service.postToBotOwner({
        botId: BOT_ID,
        text: 'Owner message: no cred.'
      })
      assertRefusalNamesStaleApp(posted, APP_B, [APP, APP_B])
      expect(sends(server)).toHaveLength(before)
    })

    it('gives an automation run the same stale-app sentence and sends nothing', async () => {
      const { server, service, bots } = await createHarness({ multiApp: true })
      bots[0]!.preferredLarkAppId = APP_B
      bots[0]!.larkApps = [{ appId: APP, region: 'lark' }]
      const notes: string[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delivery reads only these deps.
      const deps = {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeFeishuResult reads only runtime.larkHost.
        ...runtimeFeishuResult({ larkHost: service } as unknown as OrcaRuntimeService),
        runsInOwnerDm: () => false,
        noteToRun: async (_sessionId: string, _noteId: string, text: string) => {
          notes.push(text)
        }
      } as unknown as BotRunDeliveryDependencies
      const before = sends(server).length
      const completion = await deliverBotRunResult(deps, {
        automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
        run: { id: 'run-9', trigger: 'scheduled' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads id, name, agent and larkApps.
        bot: bots[0] as unknown as Bot,
        target: { runsIn: 'new', resultsTo: 'feishu', letBotReact: false },
        sessionId: 'chat-run-9',
        ended: { outcome: 'success', message: 'Owner message: run after removal.' }
      })
      expect(completion.error).toContain(`(${APP_B})`)
      expect(notes.join('\n')).toContain(`(${APP_B})`)
      expect(notes.join('\n')).not.toContain(`(${APP})`)
      expect(sends(server)).toHaveLength(before)
    })

    it('keeps the preferred app across a host restart', async () => {
      const { dir, server, service, credStore, fake, bots } = await createHarness({
        multiApp: true
      })
      bots[0]!.preferredLarkAppId = APP_B
      service.stop()
      const restarted = new LarkHostService({
        userDataPath: dir,
        getBots: () => bots,
        seam: () => fake.seam,
        host: () => ({}),
        credentialStore: credStore,
        stateStore: new LarkStateStore(':memory:'),
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: () => 1_700_000_000_000,
        connectRetryBaseMs: 20,
        outboxRetryBaseMs: 20
      })
      services.push(restarted)
      await restarted.start()
      const posted = await restarted.postToBotOwner({
        botId: BOT_ID,
        text: 'Owner message: after restart.'
      })
      expect(posted).toEqual({ ok: true, appId: APP_B, chatId: OWNER_DM_B })
    })

    it('keeps each bot’s preference to itself', async () => {
      const { server, service, bots } = await createHarness({ multiApp: true })
      const otherBot = makeTestBot({
        id: 'bot-writer',
        name: 'Writer',
        larkApps: [
          { appId: APP, region: 'lark' },
          { appId: APP_B, region: 'lark' }
        ]
      })
      bots.push(otherBot)
      bots[0]!.preferredLarkAppId = APP_B
      otherBot.preferredLarkAppId = APP
      expect(
        await service.postToBotOwner({ botId: BOT_ID, text: 'Owner message: scout.' })
      ).toMatchObject({ ok: true, appId: APP_B })
      expect(
        await service.postToBotOwner({ botId: 'bot-writer', text: 'Owner message: writer.' })
      ).toMatchObject({ ok: true, appId: APP })
      const targets = sends(server).map((op) => op.targetId)
      expect(targets).toContain(OWNER_DM_B)
      expect(targets).toContain(OWNER_OPEN_ID)
    })

    it('does not treat another app’s owner DM as this app’s, so a run there still posts', async () => {
      const { server, service, fake, bots } = await createHarness({ multiApp: true })
      const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
      fake.links.set(
        dmExternalId,
        dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
      )
      const runSession = `sess_${dmExternalId}`
      // App A holds the DM; the bot posts through B, so this run is not the mirror's card.
      bots[0]!.preferredLarkAppId = APP_B
      expect(service.ownerDmSession(runSession, { botId: BOT_ID })).toBe(false)
      const notes: unknown[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delivery reads only these deps.
      const deps = {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeFeishuResult reads only runtime.larkHost.
        ...runtimeFeishuResult({ larkHost: service } as unknown as OrcaRuntimeService),
        runsInOwnerDm: (sessionId: string, bot: Bot) =>
          service.ownerDmSession(sessionId, { botId: bot.id }),
        noteToRun: async () => {
          notes.push(1)
        }
      } as unknown as BotRunDeliveryDependencies
      const completion = await deliverBotRunResult(deps, {
        automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
        run: { id: 'run-1', trigger: 'scheduled' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads id, name, agent and larkApps.
        bot: bots[0] as unknown as Bot,
        target: { runsIn: 'new', resultsTo: 'feishu', letBotReact: false },
        sessionId: runSession,
        ended: { outcome: 'success', message: 'Owner message: B while A holds the DM.' }
      })
      expect(completion.error).toBeUndefined()
      expect(notes).toEqual([])
      expect(sends(server).at(-1)!.targetId).toBe(OWNER_DM_B)

      // The same run once A is preferred: the DM's own chat answers it, so nothing is posted.
      bots[0]!.preferredLarkAppId = APP
      expect(service.ownerDmSession(runSession, { botId: BOT_ID })).toBe(true)
      const before = sends(server).length
      const skipped = await deliverBotRunResult(deps, {
        automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
        run: { id: 'run-2', trigger: 'scheduled' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads id, name, agent and larkApps.
        bot: bots[0] as unknown as Bot,
        target: { runsIn: 'new', resultsTo: 'feishu', letBotReact: false },
        sessionId: runSession,
        ended: { outcome: 'success', message: 'Owner message: A holds the DM.' }
      })
      expect(skipped.error).toBeUndefined()
      expect(sends(server)).toHaveLength(before)
    })
  })

  it('knows a run in the owner’s own DM, where the mirror already posts its reply', async () => {
    const { server, service, fake } = await createHarness({ ownerChatId: OWNER_DM })
    await ownerSays(server, 'om_owner', OWNER_DM, 'Hi.')
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect(service.ownerDmSession('sess_1')).toBe(true)
    expect(service.ownerDmSession('sess_not_a_lark_chat')).toBe(false)
  })
})
