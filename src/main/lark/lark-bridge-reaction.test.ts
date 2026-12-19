import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { FakeLarkServer, type FakeLarkAppConfig } from './__tests__/fake-lark-server'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { trackLarkPickupAck } from './lark-ack-reaction'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_c1d2e3f4a5b60001'
const APP_PIP = 'cli_c1d2e3f4a5b60002'
const FIXED_NOW_MS = 1_700_000_100_000
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makeTestSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const starts: { externalId: string; prompt: string }[] = []
  let nextStartOutcome: Delivery | Error | null = null
  let nextSendOutcome: Delivery | Error | null = null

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
      input: { prompt: string }
    ) => {
      const override = nextStartOutcome
      nextStartOutcome = null
      if (override instanceof Error) {
        throw override
      }
      const initial = override ?? ({ outcome: 'accepted' } as const)
      if (initial.outcome === 'accepted') {
        linked.add(key.externalId)
      }
      starts.push({ externalId: key.externalId, prompt: input.prompt })
      return { conversation: key, initial }
    },
    send: async () => {
      const override = nextSendOutcome
      nextSendOutcome = null
      if (override instanceof Error) {
        throw override
      }
      return override ?? ({ outcome: 'accepted' } as const)
    },
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return {
    seam,
    starts,
    emit: (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    },
    setNextStart: (next: Delivery | Error) => {
      nextStartOutcome = next
    },
    setNextSend: (next: Delivery | Error) => {
      nextSendOutcome = next
    }
  }
}

function makeMemoryJournal(owed: JournalConnectorReplyRow[]) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => owed.filter((row) => !sent.has(row.deliveryId)),
    readOwed: async (account, after, limit) =>
      owed
        .filter((row) => row.account === account && !sent.has(row.deliveryId))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      keys.forEach((key) => sent.add(key.deliveryId))
    }
  }
  return { journal, sent }
}

describe('Lark acknowledgement reaction', () => {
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

  it('acknowledges inbound messages with OnIt without 231001 errors while surfacing real permission failures in apiErrors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-reaction-test-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      reactionError: {
        httpStatus: 400,
        code: 231002,
        msg: 'The operator has no permission to react on the specific message.'
      }
    })
    await server.start()
    servers.push(server)

    const bots = [
      makeTestBot({ id: 'bot-scout', name: 'Scout' }),
      makeTestBot({ id: 'bot-pip', name: 'Pip' })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeTestSeam()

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
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_ok',
        chat_id: 'oc_dm_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'ack reaction check' })
      }
    })
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_rx_ok', emojiType: 'OnIt' })
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect((await service.listAppStates()).find((a) => a.appId === APP_SCOUT)?.apiErrors).toEqual(
      []
    )

    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_231002',
        chat_id: 'oc_dm_pip_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'pip permission error check' })
      }
    })
    await vi.waitFor(() =>
      expect(fake.starts.some((s) => s.prompt === 'pip permission error check')).toBe(true)
    )
    await vi.waitFor(async () => {
      const pip = (await service.listAppStates()).find((a) => a.appId === APP_PIP)
      expect(pip?.apiErrors).toContainEqual(
        expect.objectContaining({
          path: '/open-apis/im/v1/messages/om_rx_231002/reactions',
          httpStatus: 400,
          code: 231002
        })
      )
    })
  })

  it('keeps OnIt across state-only turn-ended and failed delivery, then removes it after DM and group delivery', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const dir = mkdtempSync(join(tmpdir(), 'lark-reaction-lifecycle-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    const scoutConfig: FakeLarkAppConfig = {
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      sendErrors: []
    }
    server.registerApp(scoutConfig)
    await server.start()
    servers.push(server)

    const bots = [makeTestBot({ id: 'bot-scout', name: 'Scout' })]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeTestSeam()
    const owed: JournalConnectorReplyRow[] = []
    const { journal, sent } = makeMemoryJournal(owed)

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
      replyJournal: () => journal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)

    // 1. DM turn: OnIt added, NOT cleared on stateOnly turn-ended or transient delivery failure.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_deliv',
        chat_id: 'oc_dm_deliv',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check status' })
      }
    })
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_dm_deliv', emojiType: 'OnIt' })
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))

    const dmExternalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_deliv')
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'ws-1',
      paneKey: 'pane-1',
      turnId: 1,
      stopReason: 'success',
      at: FIXED_NOW_MS,
      stateOnly: true
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(server.deletedReactions).toEqual([])

    // Delivery fails: OnIt must remain until delivery actually succeeds.
    scoutConfig.patchError = { httpStatus: 400, code: 230099, msg: 'patch rejected' }
    scoutConfig.sendErrors!.push({ httpStatus: 400, code: 230099, msg: 'send rejected' })
    owed.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_deliv',
      conversation: { source: 'lark', externalId: dmExternalId },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'om_dm_deliv',
      queued: false,
      fill: {
        outcome: 'answered',
        prose: 'All checks passed.',
        answerDeliveryId: 'om_dm_deliv',
        filledAt: FIXED_NOW_MS
      }
    })
    service.repliesFilled()
    await vi.waitFor(() =>
      expect(
        warn.mock.calls.some(
          (call) => typeof call[0] === 'string' && call[0].includes('reply delivery failed')
        )
      ).toBe(true)
    )
    expect(sent.has('om_dm_deliv')).toBe(false)
    expect(server.deletedReactions).toEqual([])

    // Retry succeeds: answer delivered, then OnIt deleted over HTTP.
    scoutConfig.patchError = undefined
    service.repliesFilled()
    await vi.waitFor(() => expect(sent.has('om_dm_deliv')).toBe(true))
    expect(server.ops.some((op) => op.content?.includes('All checks passed.'))).toBe(true)
    await vi.waitFor(() =>
      expect(server.deletedReactions).toEqual([{ messageId: 'om_dm_deliv', reactionId: 'rx_1' }])
    )

    // 2. Group thread + merged inTurn follow-up: OnIt stays during inTurn, both cleared after sendGroup.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_root',
        chat_id: 'oc_grp_rx',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 review PR' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_grp_root', emojiType: 'OnIt' })
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(2))

    fake.setNextSend({ outcome: 'accepted', inTurn: true })
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_follow',
        chat_id: 'oc_grp_rx',
        chat_type: 'group',
        root_id: 'om_grp_root',
        thread_id: 'omt_om_grp_root',
        message_type: 'text',
        content: JSON.stringify({ text: 'also check linting' })
      }
    })
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_grp_follow', emojiType: 'OnIt' })
    )
    // inTurn acceptance must NOT clear OnIt prematurely.
    expect(server.deletedReactions).toEqual([{ messageId: 'om_dm_deliv', reactionId: 'rx_1' }])

    const groupExternalId = larkConversationExternalId(APP_SCOUT, 'omt_om_grp_root')
    owed.push(
      {
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: 'om_grp_root',
        conversation: { source: 'lark', externalId: groupExternalId },
        sessionId: 's-2',
        epoch: 'e-1',
        messageId: 'om_grp_root',
        queued: false,
        fill: {
          outcome: 'answered',
          prose: 'Group review complete.',
          answerDeliveryId: 'om_grp_root',
          filledAt: FIXED_NOW_MS
        }
      },
      {
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: 'om_grp_follow',
        conversation: { source: 'lark', externalId: groupExternalId },
        sessionId: 's-2',
        epoch: 'e-1',
        messageId: 'om_grp_follow',
        queued: false,
        fill: {
          outcome: 'answered',
          prose: 'Group review complete.',
          answerDeliveryId: 'om_grp_root',
          filledAt: FIXED_NOW_MS
        }
      }
    )
    service.repliesFilled()
    await vi.waitFor(() => expect(sent.has('om_grp_follow')).toBe(true))
    expect(server.ops.some((op) => op.content?.includes('Group review complete.'))).toBe(true)
    await vi.waitFor(() =>
      expect(server.deletedReactions).toEqual(
        expect.arrayContaining([
          { messageId: 'om_grp_root', reactionId: 'rx_2' },
          { messageId: 'om_grp_follow', reactionId: 'rx_3' }
        ])
      )
    )
  })

  it('removes OnIt on turn failure, dispatch error, refused delivery, and unlink, and logs delete errors once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const dir = mkdtempSync(join(tmpdir(), 'lark-reaction-failures-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    const scoutConfig: FakeLarkAppConfig = {
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    }
    server.registerApp(scoutConfig)
    await server.start()
    servers.push(server)

    const bots = [makeTestBot({ id: 'bot-scout', name: 'Scout' })]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeTestSeam()
    const owed: JournalConnectorReplyRow[] = []
    const { journal, sent } = makeMemoryJournal(owed)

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
      replyJournal: () => journal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)

    const pushDm = (messageId: string, chatId: string, text: string) =>
      server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: chatId,
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text })
        }
      })

    // 1. Outbox turn failure posts notice and clears OnIt.
    await pushDm('om_turn_fail', 'oc_fail_1', 'run failing task')
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_turn_fail', emojiType: 'OnIt' })
    )
    owed.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_turn_fail',
      conversation: {
        source: 'lark',
        externalId: larkConversationExternalId(APP_SCOUT, 'oc_fail_1')
      },
      sessionId: 's-fail',
      epoch: 'e-1',
      messageId: 'om_turn_fail',
      queued: false,
      fill: {
        outcome: 'failed',
        answerDeliveryId: 'om_turn_fail',
        filledAt: FIXED_NOW_MS
      }
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(sent.has('om_turn_fail')).toBe(true))
    await vi.waitFor(() =>
      expect(server.deletedReactions).toContainEqual({
        messageId: 'om_turn_fail',
        reactionId: 'rx_1'
      })
    )

    // 2. Dispatch failure posts failure note and clears OnIt.
    fake.setNextStart(new Error('seam unavailable'))
    await pushDm('om_dispatch_err', 'oc_fail_2', 'boom')
    await vi.waitFor(() =>
      expect(server.deletedReactions).toContainEqual({
        messageId: 'om_dispatch_err',
        reactionId: 'rx_2'
      })
    )
    expect(server.ops.some((op) => op.content?.includes("Couldn't start on this"))).toBe(true)

    // 3. Refused delivery clears OnIt.
    fake.setNextStart({ outcome: 'refused', reason: 'chat_gone' })
    await pushDm('om_refused', 'oc_fail_3', 'refused msg')
    await vi.waitFor(() =>
      expect(server.deletedReactions).toContainEqual({
        messageId: 'om_refused',
        reactionId: 'rx_3'
      })
    )

    // 4. Unlinked conversation clears pending OnIt.
    await pushDm('om_unlinked', 'oc_fail_4', 'will unlink')
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_unlinked', emojiType: 'OnIt' })
    )
    await vi.waitFor(() => expect(fake.starts.some((s) => s.prompt === 'will unlink')).toBe(true))
    fake.emit({
      kind: 'unlinked',
      conversation: {
        source: 'lark',
        externalId: larkConversationExternalId(APP_SCOUT, 'oc_fail_4')
      },
      worktreeId: 'ws-1',
      paneKey: 'pane-4'
    })
    await vi.waitFor(() =>
      expect(server.deletedReactions).toContainEqual({
        messageId: 'om_unlinked',
        reactionId: 'rx_4'
      })
    )

    // 5. Delete reaction error (already removed) is swallowed, logged once, and never blocks delivery.
    warn.mockClear()
    scoutConfig.deleteReactionError = {
      httpStatus: 400,
      code: 231003,
      msg: 'reaction does not exist'
    }
    await pushDm('om_del_err', 'oc_fail_5', 'already removed')
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_del_err', emojiType: 'OnIt' })
    )
    owed.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_del_err',
      conversation: {
        source: 'lark',
        externalId: larkConversationExternalId(APP_SCOUT, 'oc_fail_5')
      },
      sessionId: 's-del-err',
      epoch: 'e-1',
      messageId: 'om_del_err',
      queued: false,
      fill: {
        outcome: 'answered',
        prose: 'Delivered even if reaction is gone.',
        answerDeliveryId: 'om_del_err',
        filledAt: FIXED_NOW_MS
      }
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(sent.has('om_del_err')).toBe(true))
    await vi.waitFor(() => {
      const clearWarns = warn.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].includes('failed to clear acknowledgement')
      )
      expect(clearWarns).toHaveLength(1)
    })

    // 6. Failed OnIt reaction logs, records diagnostics error, and falls back to a plain-text reply.
    warn.mockClear()
    scoutConfig.deleteReactionError = undefined
    scoutConfig.reactionError = { httpStatus: 400, code: 231001, msg: 'reaction failed' }
    await pushDm('om_rx_fail', 'oc_fail_6', 'hello after reaction error')
    await vi.waitFor(() =>
      expect(fake.starts.some((s) => s.prompt === 'hello after reaction error')).toBe(true)
    )
    await vi.waitFor(() =>
      expect(server.ops).toContainEqual(
        expect.objectContaining({
          kind: 'reply',
          targetId: 'om_rx_fail',
          msgType: 'text',
          content: JSON.stringify({ text: 'On it.' }),
          replyInThread: false
        })
      )
    )
    expect(warn).toHaveBeenCalledWith('[lark-bridge] pickup reaction failed', {
      appId: APP_SCOUT,
      messageId: 'om_rx_fail',
      code: 231001,
      httpStatus: 400
    })
    const states = await service.listAppStates()
    expect(states[0]?.apiErrors).toContainEqual(
      expect.objectContaining({
        path: '/open-apis/im/v1/messages/om_rx_fail/reactions',
        httpStatus: 400,
        code: 231001
      })
    )

    // 7. Monthly quota exhaustion logs the reaction failure and skips the fallback reply.
    warn.mockClear()
    scoutConfig.reactionError = { httpStatus: 429, code: 99991403, msg: 'monthly quota exhausted' }
    await pushDm('om_rx_quota', 'oc_fail_7', 'quota exhausted msg')
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith('[lark-bridge] pickup reaction failed', {
        appId: APP_SCOUT,
        messageId: 'om_rx_quota',
        code: 99991403,
        httpStatus: 429
      })
    )
    expect(server.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_rx_quota')).toBe(
      false
    )
  })

  it('aborts an in-flight fallback reply on ack clear and never retries rate-limited fallbacks', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let replyCalls = 0
      let replySignal: AbortSignal | undefined
      const replyStarted = Promise.withResolvers<void>()
      const client = new LarkRestClient({
        appId: APP_SCOUT,
        appSecret: 'sec',
        region: 'lark',
        sleep: async () => undefined,
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url.includes('/tenant_access_token/')) {
            return new Response(
              JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 })
            )
          }
          if (url.includes('/reactions')) {
            return new Response(JSON.stringify({ code: 231001, msg: 'reaction failed' }), {
              status: 400
            })
          }
          replyCalls += 1
          replySignal = init?.signal ?? undefined
          if (replyCalls === 1) {
            replyStarted.resolve()
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
                once: true
              })
            })
          }
          return new Response(JSON.stringify({ code: 99991400, msg: 'rate limited' }), {
            status: 429
          })
        }
      })
      const ackReactions = new ConnectorAckReactions<string>(async () => undefined)

      // 1. Clearing the ack aborts an in-flight fallback reply instead of posting after answer.
      trackLarkPickupAck(ackReactions, client, APP_SCOUT, 'om_abort')
      await replyStarted.promise
      expect(replySignal?.aborted).toBe(false)
      await ackReactions.clear(APP_SCOUT, ['om_abort'])
      expect(replySignal?.aborted).toBe(true)

      // 2. A rate-limited fallback reply does not retry (maxRateLimitRetries: 0).
      trackLarkPickupAck(ackReactions, client, APP_SCOUT, 'om_429')
      await vi.waitFor(() => expect(replyCalls).toBe(2))
      await ackReactions.clear(APP_SCOUT, ['om_429'])
      expect(replyCalls).toBe(2)
    } finally {
      warn.mockRestore()
    }
  })
})
