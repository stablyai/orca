import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { answersThroughOutbox } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { Delivery } from '../external-conversations/external-conversation-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { FakeLarkAppConfig } from './__tests__/fake-lark-http-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

const dmMessage = (
  messageId: string,
  chatId: string,
  text: string,
  openId = 'ou_owner_ada',
  createTime?: string
) => ({
  sender: { sender_id: { open_id: openId }, sender_type: 'user' },
  message: {
    message_id: messageId,
    chat_id: chatId,
    chat_type: 'p2p',
    message_type: 'text',
    content: JSON.stringify({ text }),
    ...(createTime ? { create_time: createTime } : {})
  }
})

type RecordedStart = {
  externalId: string
  botId: string
  prompt: string
  role?: string
  replyAccount?: string
  noAccessCount: number
}

function makeFakeSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const starts: RecordedStart[] = []
  const sends: {
    externalId: string
    text: string
    noAccessCount: number
    replyAccount?: string
  }[] = []
  const answers: { externalId: string; promptId: string; answer: unknown }[] = []
  const cancels: { externalId: string; turnId?: number }[] = []
  let nextStartOutcome: Delivery | null = null
  let nextSendOutcome: Delivery | null = null

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    receipts: { known: () => false },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: {
        target: { botId: string }
        prompt: string
        reply?: { account: string }
        asker?: { role: string; context: { kind: string }[] }
      }
    ) => {
      const initial = nextStartOutcome ?? ({ outcome: 'accepted' } as const)
      nextStartOutcome = null
      if (initial.outcome === 'accepted') {
        linked.add(key.externalId)
      }
      starts.push({
        externalId: key.externalId,
        botId: input.target.botId,
        prompt: input.prompt,
        role: input.asker?.role,
        replyAccount: input.reply?.account,
        noAccessCount: input.asker?.context.filter((c) => c.kind === 'no_access').length ?? 0
      })
      return { conversation: key, initial }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      msg: { text: string; reply?: { account: string }; asker?: { context: { kind: string }[] } }
    ) => {
      const outcome = nextSendOutcome ?? ({ outcome: 'accepted' } as const)
      nextSendOutcome = null
      sends.push({
        externalId: key.externalId,
        text: msg.text,
        replyAccount: msg.reply?.account,
        noAccessCount: msg.asker?.context.filter((c) => c.kind === 'no_access').length ?? 0
      })
      return outcome
    },
    answer: async (
      _host: unknown,
      key: { externalId: string },
      promptId: string,
      answer: unknown
    ) => {
      answers.push({ externalId: key.externalId, promptId, answer })
      return { outcome: 'accepted' as const }
    },
    cancel: async (_host: unknown, key: { externalId: string }, _id?: string, turnId?: number) => {
      cancels.push({ externalId: key.externalId, ...(turnId !== undefined ? { turnId } : {}) })
      return { outcome: 'accepted' as const }
    }
  } as unknown as ExternalConversationSeam

  const emit = (event: ConversationEvent) => {
    for (const listener of listeners) {
      listener(event)
    }
  }

  return {
    seam,
    starts,
    sends,
    answers,
    cancels,
    emit,
    setNextStartOutcome: (d: Delivery | null) => {
      nextStartOutcome = d
    },
    setNextSendOutcome: (d: Delivery | null) => {
      nextSendOutcome = d
    }
  }
}

function makeFakeReplyJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const sentKeys: { account: string; deliveryId: string }[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      for (const k of keys) {
        sentKeys.push(k)
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }
  return { journal, rows, sentKeys }
}

describe('LarkHostService + LarkBridge', () => {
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
    options: Partial<
      Pick<
        FakeLarkAppConfig,
        'replyInThreadUnsupported' | 'recalledMessageIds' | 'messagesById' | 'getMessageError'
      >
    > = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-bridge-test-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ...options
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        members: [{ id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_SCOUT }]
      }),
      makeTestBot({
        id: 'bot-pip',
        name: 'Pip',
        // Sam is listed with APP_SCOUT workspaceId to verify per-app isolation rejects Sam on APP_PIP.
        members: [{ id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_SCOUT }]
      })
    ]

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeFakeSeam()
    const replyOutbox = makeFakeReplyJournal()
    let nowMs = 1_700_000_000_000

    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      region: 'feishu',
      botId: 'bot-pip',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => replyOutbox.journal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => nowMs,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(service)

    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    return { dir, server, service, credStore, stateStore, fake, replyOutbox, bots }
  }

  it('routes 1:1 per appId order-independently, enforces per-app member scope, and ignores unmentioned top-level group chatter', async () => {
    const { server, stateStore, fake } = await createHarness()
    expect(answersThroughOutbox('lark')).toBe(true)

    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      dmMessage('om_dm_scout', 'oc_dm_ada', 'status report')
    )
    await server.pushEvent(
      APP_PIP,
      'im.message.receive_v1',
      dmMessage('om_dm_pip', 'oc_dm_ada_pip', 'triage bugs')
    )

    await vi.waitFor(() => expect(fake.starts).toHaveLength(2))
    expect(fake.starts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          botId: 'bot-scout',
          prompt: 'status report',
          role: 'owner',
          replyAccount: larkReplyAccount(APP_SCOUT)
        }),
        expect.objectContaining({
          botId: 'bot-pip',
          prompt: 'triage bugs',
          role: 'owner',
          replyAccount: larkReplyAccount(APP_PIP)
        })
      ])
    )

    // App-A member Sam messaging App-B must be rejected even though Sam is in Pip's members with workspaceId: APP_SCOUT.
    await server.pushEvent(
      APP_PIP,
      'im.message.receive_v1',
      dmMessage('om_sam_wrong_app', 'oc_dm_sam_pip', 'hello pip', 'ou_member_sam')
    )
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_sam_wrong_app')
      ).toBe(true)
    )
    expect(fake.starts).toHaveLength(2)

    // Unmentioned top-level group message from a fresh sender -> ignored; sentinel DM proves dispatch settled.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_chatter_only' }, sender_type: 'user' },
      message: {
        message_id: 'om_group_chatter',
        chat_id: 'oc_group_1',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: 'lunch at noon?' })
      }
    })
    await vi.waitFor(() =>
      expect(stateStore.listSeenPeople(APP_SCOUT).some((p) => p.openId === 'ou_chatter_only')).toBe(
        true
      )
    )
    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      dmMessage('om_sentinel_dm', 'oc_dm_sentinel', 'sentinel')
    )
    await vi.waitFor(() => expect(fake.starts.some((s) => s.prompt === 'sentinel')).toBe(true))
    expect(fake.starts.some((s) => s.prompt === 'lunch at noon?')).toBe(false)
  })

  // The harness clock reads 1_700_000_000_000.
  const SENT_65_MIN_AGO = '1699996100000'
  const SENT_JUST_NOW = '1699999990000'
  const lateItem = (fields: Record<string, unknown> = {}) => ({
    om_first: [
      { message_id: 'om_first', msg_type: 'text', create_time: SENT_65_MIN_AGO, ...fields }
    ]
  })
  const pushFirstThenNext = async (
    { server, fake }: Awaited<ReturnType<typeof createHarness>>,
    createTime: string
  ) => {
    for (const [id, text, sentAt] of [
      ['om_first', 'first', createTime],
      ['om_next', 'next', SENT_JUST_NOW]
    ] as const) {
      await server.pushEvent(
        APP_SCOUT,
        'im.message.receive_v1',
        dmMessage(id, 'oc_dm_ada', text, 'ou_owner_ada', sentAt)
      )
    }
    const prompts = () => [...fake.starts.map((s) => s.prompt), ...fake.sends.map((s) => s.text)]
    // One chat's messages keep their order, so the first is settled once the next arrived.
    await vi.waitFor(() => expect(prompts()).toContain('next'))
    return prompts()
  }

  it.each([
    ['marked deleted', { messagesById: lateItem({ deleted: true }) }],
    ['refused as deleted', { getMessageError: { httpStatus: 400, code: 230110, msg: 'deleted' } }],
    ['refused as recalled', { getMessageError: { httpStatus: 400, code: 230011, msg: 'recalled' } }]
  ])('drops a late redelivery of a message that is %s', async (_name, options) => {
    const harness = await createHarness(options)
    expect(await pushFirstThenNext(harness, SENT_65_MIN_AGO)).toEqual(['next'])
    await vi.waitFor(() => expect(harness.server.reactions).toHaveLength(1))
    expect(harness.server.reactions[0]?.messageId).toBe('om_next')
    expect(harness.server.ops.filter((op) => op.targetId === 'om_first')).toEqual([])
    expect(harness.server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)
  })

  it.each([
    ['still exists', { messagesById: lateItem() }],
    ['cannot be looked up', { getMessageError: { httpStatus: 500, code: 1, msg: 'server error' } }]
  ])('delivers a late message once when it %s', async (_name, options) => {
    const harness = await createHarness(options)
    expect(await pushFirstThenNext(harness, SENT_65_MIN_AGO)).toEqual(['first', 'next'])
    expect(harness.server.getMessageRequests).toEqual([{ appId: APP_SCOUT, messageId: 'om_first' }])
  })

  it('delivers a fresh message without looking it up', async () => {
    const harness = await createHarness({ messagesById: lateItem({ deleted: true }) })
    expect(await pushFirstThenNext(harness, SENT_JUST_NOW)).toEqual(['first', 'next'])
    expect(harness.server.getMessageRequests).toEqual([])
  })

  it('delivers answers from shared journal outbox across transient send failures and restarts', async () => {
    const { dir, server, service, credStore, fake, replyOutbox, bots } = await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_persist')

    // Simulate transient failure on first sendMessage, then recovery on retry.
    const originalSend = LarkRestClient.prototype.sendMessage
    let failOnce = true
    vi.spyOn(LarkRestClient.prototype, 'sendMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (failOnce) {
        failOnce = false
        throw new Error('transient_network_failure')
      }
      return originalSend.call(this, input)
    })

    replyOutbox.rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_1',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_1',
      epoch: 'ep_1',
      messageId: 'm_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_1',
        prose: 'Recovered after send failure.',
        tookMs: 4_000,
        filledAt: 1_700_000_004_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(replyOutbox.sentKeys).toHaveLength(1))
    expect(server.ops.some((op) => op.content?.includes('Recovered after send failure.'))).toBe(
      true
    )

    // Restart recovery: new LarkHostService drains a pre-existing filled outbox row on start.
    service.stop()
    replyOutbox.rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_restart',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_1',
      epoch: 'ep_1',
      messageId: 'm_2',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_restart',
        prose: 'Survived restart via shared outbox.',
        tookMs: 2_000,
        filledAt: 1_700_000_008_000
      }
    })

    const restarted = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => replyOutbox.journal,
      credentialStore: credStore,
      stateStore: new LarkStateStore(':memory:'),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      outboxRetryBaseMs: 20
    })
    services.push(restarted)
    await restarted.start()

    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.content?.includes('Survived restart via shared outbox.'))
      ).toBe(true)
    )

    // Overlapping drains send each owed answer exactly once.
    let releaseGate: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    let gatedOnce = true
    vi.spyOn(LarkRestClient.prototype, 'sendMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (gatedOnce) {
        gatedOnce = false
        await firstGate
      }
      return originalSend.call(this, input)
    })
    replyOutbox.rows.push(
      {
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: 'om_overlap_1',
        conversation: { source: 'lark', externalId },
        sessionId: 'sess_1',
        epoch: 'ep_1',
        messageId: 'm_3',
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: 'om_overlap_1',
          prose: 'Overlap answer one.',
          tookMs: 1_000,
          filledAt: 1_700_000_010_000
        }
      },
      {
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: 'om_overlap_2',
        conversation: { source: 'lark', externalId },
        sessionId: 'sess_1',
        epoch: 'ep_1',
        messageId: 'm_4',
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: 'om_overlap_2',
          prose: 'Overlap answer two.',
          tookMs: 1_000,
          filledAt: 1_700_000_011_000
        }
      }
    )
    const p1 = restarted.bridge.drainReplies(APP_SCOUT)
    const p2 = restarted.bridge.drainReplies(APP_SCOUT)
    releaseGate?.()
    await Promise.all([p1, p2])
    expect(server.ops.filter((op) => op.content?.includes('Overlap answer one.'))).toHaveLength(1)
    expect(server.ops.filter((op) => op.content?.includes('Overlap answer two.'))).toHaveLength(1)
  })
})
