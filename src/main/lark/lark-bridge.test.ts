import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { answersThroughOutbox } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { Delivery } from '../external-conversations/external-conversation-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

const dmMessage = (messageId: string, chatId: string, text: string, openId = 'ou_owner_ada') => ({
  sender: { sender_id: { open_id: openId }, sender_type: 'user' },
  message: {
    message_id: messageId,
    chat_id: chatId,
    chat_type: 'p2p',
    message_type: 'text',
    content: JSON.stringify({ text })
  }
})

const groupMention = (messageId: string, chatId: string, thread = {}) => ({
  sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
  message: {
    ...thread,
    message_id: messageId,
    chat_id: chatId,
    chat_type: 'group',
    message_type: 'text',
    content: JSON.stringify({ text: '@_user_1 run check' }),
    mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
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
    options: { replyInThreadUnsupported?: boolean; recalledMessageIds?: string[] } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-bridge-test-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      replyInThreadUnsupported: options.replyInThreadUnsupported,
      recalledMessageIds: options.recalledMessageIds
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

  it('binds a native Stop to its authorized Feishu chat, bubble and original turn only', async () => {
    const { server, bots, fake } = await createHarness()
    bots[1].larkApps = [{ appId: APP_PIP, region: 'feishu', nativeProgress: true }]
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', dmMessage('om_1', 'oc_dm', 'run'))
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    const externalId = larkConversationExternalId(APP_PIP, 'oc_dm')
    const conversation = { source: 'lark' as const, externalId }
    const pane = { conversation, worktreeId: 'folder:pip', paneKey: 'pane:1' }
    fake.emit({ ...pane, kind: 'turn-started', at: 42, deliveryId: 'om_1' })
    const writes = () => server.ops.filter((op) => op.msgType === 'message_cot')
    await vi.waitFor(() => expect(writes()[1]?.kind).toBe('patch'))
    const stop = (operator = 'ou_owner_ada', cot = 'ct_1') =>
      server.pushEvent(APP_PIP, 'card.action.trigger', {
        operator: { open_id: operator },
        action: { tag: 'cot_stop', value: { cot_id: cot, message_id: 'om_bubble' } },
        context: { open_message_id: 'om_bubble', open_chat_id: 'oc_dm' }
      })
    await stop('ou_member_sam')
    await stop(undefined, 'ct_wrong')
    expect(fake.cancels).toEqual([])
    await Promise.all([stop(), stop()])
    expect(fake.cancels).toEqual([{ externalId, turnId: 42 }])
    await vi.waitFor(() => expect(writes()[2]?.targetId).toContain('complete/ct_1'))
  })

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

  it('supports Stop on the initial group status card, recalls superseded cards, and cleans up turn state at turn end', async () => {
    const { server, fake } = await createHarness()

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_sam' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_root',
        chat_id: 'oc_eng',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 summarize README' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    const externalId = fake.starts[0]!.externalId
    const statusReply = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_grp_root' && op.replyInThread
    )!

    // Click Stop using the exact payload on the initial status card (patched to canonical threadId).
    const patchOp = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === statusReply.messageId
    )
    expect(patchOp?.content).toContain(externalId)
    await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_member_sam' },
      action: { tag: 'button', value: { action: 'stop', externalId } },
      context: { open_message_id: statusReply.messageId, open_chat_id: 'oc_eng' }
    })
    expect(fake.cancels).toEqual([{ externalId }])

    // Second message mid-turn reuses the single active status card without posting a second card.
    const repliesBeforeSecond = server.ops.filter((op) => op.kind === 'reply').length
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_sam' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_second',
        chat_id: 'oc_eng',
        chat_type: 'group',
        thread_id: 'omt_om_grp_root',
        root_id: 'om_grp_root',
        message_type: 'text',
        content: JSON.stringify({ text: 'second question' })
      }
    })
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1))
    expect(server.ops.filter((op) => op.kind === 'reply')).toHaveLength(repliesBeforeSecond)
    expect(
      server.ops.some((op) => op.kind === 'delete' && op.messageId === statusReply.messageId)
    ).toBe(false)

    // Prompts still post while the merged turn is active.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:1',
      prompt: {
        promptId: 'prompt_turn2',
        kind: 'approval',
        tool: 'Bash',
        summary: '`pnpm test`',
        options: [{ id: 'allow', label: 'Allow' }],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Bash'))).toBe(true)
    )

    // Single turn-ended recalls the single status card and leaves no stale slot behind.
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:1',
      turnId: 1,
      stopReason: 'success',
      stateOnly: true,
      at: 1_700_000_008_000
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'delete' && op.messageId === statusReply.messageId)
      ).toBe(true)
    )

    // A Stop callback carrying turnId forwards turnId to seam.cancel so late taps never stop a newer turn.
    await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_member_sam' },
      action: { tag: 'button', value: { action: 'stop', externalId, turnId: '42' } },
      context: { open_message_id: statusReply.messageId, open_chat_id: 'oc_eng' }
    })
    expect(fake.cancels.at(-1)).toEqual({ externalId, turnId: 42 })

    // Subsequent Orca-typed turn-ended must NOT post to Lark; flush with a sentinel DM so async handlers finish.
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:1',
      turnId: 3,
      stopReason: 'success',
      lastAssistantMessage: 'should not leak from cleared turn',
      at: 1_700_000_010_000
    })
    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      dmMessage('om_flush_after_cleanup', 'oc_dm_flush', 'flush cleanup')
    )
    await vi.waitFor(() => expect(fake.starts.some((s) => s.prompt === 'flush cleanup')).toBe(true))
    expect(server.ops.some((op) => op.content?.includes('should not leak from cleared turn'))).toBe(
      false
    )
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

    // Overlapping drains send each owed answer exactly once (B3).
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

  it('falls back to plain reply and logs when reply_in_thread is rejected, remembering fallback for later sends', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, fake, replyOutbox } = await createHarness({
      replyInThreadUnsupported: true
    })

    const mention = groupMention('om_plain_root', 'oc_no_threads')
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', mention)
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('reply_in_thread rejected'),
      expect.objectContaining({ appId: APP_SCOUT, chatId: 'oc_no_threads' })
    )

    const statusOp = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_plain_root'
    )!
    expect(statusOp.replyInThread).toBe(false)

    const externalId = fake.starts[0]!.externalId
    replyOutbox.rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_plain_root',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_plain',
      epoch: 'ep_1',
      messageId: 'm_plain',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_plain_root',
        prose: 'Plain reply answer delivered.',
        tookMs: 3_000,
        filledAt: 1_700_000_003_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'reply' &&
            op.targetId === 'om_plain_root' &&
            op.messageId !== statusOp.messageId &&
            op.replyInThread === false &&
            op.content?.includes('Plain reply answer delivered.')
        )
      ).toBe(true)
    )
    expect(
      server.ops.some(
        (op) =>
          op.kind === 'patch' &&
          op.messageId === statusOp.messageId &&
          op.content?.includes('Done · 3s')
      )
    ).toBe(true)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])

    // A later send in the same chat skips reply_in_thread without logging a second fallback warning.
    warnSpy.mockClear()
    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      groupMention('om_plain_next', 'oc_no_threads')
    )
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_plain_next')).toBe(
        true
      )
    )
    expect(
      server.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_plain_next')?.replyInThread
    ).toBe(false)
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('keeps threads on for the chat when a reply fails because its root message was recalled', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const recalledMessageIds = ['om_recalled_root']
    const { server, fake } = await createHarness({ recalledMessageIds })
    const mention = (messageId: string, thread = {}) =>
      server.pushEvent(APP_SCOUT, 'im.message.receive_v1', groupMention(messageId, 'oc_ok', thread))
    const threaded = (messageId: string) =>
      server.ops.find((op) => op.kind === 'reply' && op.targetId === messageId)?.replyInThread

    // Opening a thread on a root recalled before the bot replied.
    await mention('om_recalled_root')
    await vi.waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('handler'), expect.anything())
    )
    await mention('om_live_root')
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect(threaded('om_live_root')).toBe(true)

    // Replying in a thread whose root was recalled after it opened.
    recalledMessageIds.push('om_live_root')
    await mention('om_follow_up', { root_id: 'om_live_root', thread_id: 'omt_om_live_root' })
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1))

    await mention('om_next_root')
    await vi.waitFor(() => expect(fake.starts).toHaveLength(2))
    expect(threaded('om_next_root')).toBe(true)
  })

  it('closes sockets unconditionally on bot delete even if credential delete throws, and isolates connect failures across apps', async () => {
    const { service, credStore } = await createHarness()
    vi.spyOn(credStore, 'deleteAppsForBot').mockRejectedValueOnce(new Error('keychain_locked'))

    await expect(service.forgetBot('bot-scout')).rejects.toThrow('keychain_locked')
    expect(service.wsManager.getConnectionState(APP_SCOUT)).toBe('disconnected')
    await vi.waitFor(() => expect(service.wsManager.getConnectionState(APP_PIP)).toBe('connected'))

    // Isolate connect failures: one failing app does not abort the rest, and retries back off exponentially (B1).
    let remainingFailures = 3
    const scheduledDelays: number[] = []
    const realSetTimeout = globalThis.setTimeout
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spy wrapper forwards all arguments to real setTimeout and preserves its return type
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number' && delay >= 20 && delay <= 200) {
        scheduledDelays.push(delay)
      }
      return realSetTimeout(fn, delay, ...args)
    }) as typeof setTimeout)
    const realConnect = service.wsManager.connectApp.bind(service.wsManager)
    vi.spyOn(service.wsManager, 'connectApp').mockImplementation(async (cfg) => {
      if (cfg.appId === APP_SCOUT && remainingFailures > 0) {
        remainingFailures -= 1
        throw new Error('connect_blip')
      }
      return realConnect(cfg)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await service.syncSavedApps()
    await vi.waitFor(() => expect(service.wsManager.getConnectionState(APP_PIP)).toBe('connected'))
    await vi.waitFor(() =>
      expect(service.wsManager.getConnectionState(APP_SCOUT)).toBe('connected')
    )
    expect(scheduledDelays.slice(0, 3)).toEqual([20, 40, 80])
  })

  it('drops turn slots on refused sends and merges inTurn messages so no stale slots remain', async () => {
    const { server, fake } = await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_slots')

    // 1) Refused start immediately recalls its status card and drops the slot.
    fake.setNextStartOutcome({ outcome: 'refused', reason: 'agent_not_reachable' })
    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      dmMessage('om_refused', 'oc_dm_slots', 'hello while offline')
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    const refusedCard = server.ops.find(
      (op) => op.kind === 'send' && op.targetId === 'oc_dm_slots' && op.content?.includes('Working')
    )!
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'delete' && op.messageId === refusedCard.messageId)
      ).toBe(true)
    )

    // 2) First accepted DM + second DM joining the running turn (inTurn: true) share one turn-ended.
    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      dmMessage('om_dm_1', 'oc_dm_slots', 'first turn')
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(2))

    fake.setNextSendOutcome({ outcome: 'accepted', inTurn: true })
    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      dmMessage('om_dm_2', 'oc_dm_slots', 'joined running turn')
    )
    await vi.waitFor(() => expect(fake.sends).toHaveLength(1))

    const secondCard = server.ops.findLast(
      (op) => op.kind === 'send' && op.targetId === 'oc_dm_slots' && op.content?.includes('Working')
    )!
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:1',
      turnId: 1,
      stopReason: 'success',
      stateOnly: true,
      at: 1_700_000_010_000
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'delete' && op.messageId === secondCard.messageId)
      ).toBe(true)
    )

    // No stale slot remains: a turn-ended emitted after that single turn-ended must not post.
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId },
      worktreeId: 'folder:scout',
      paneKey: 'pane:1',
      turnId: 2,
      stopReason: 'success',
      lastAssistantMessage: 'stale-slot-leak',
      at: 1_700_000_011_000
    })
    // Drain the event loop with a sentinel message on another chat.
    await server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      dmMessage('om_sentinel', 'oc_dm_other', 'sentinel')
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(3))
    expect(server.ops.some((op) => op.content?.includes('stale-slot-leak'))).toBe(false)
  })
})
