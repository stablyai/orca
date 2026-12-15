import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  JournalConnectorReplyReadOptions,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-bridge'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('LarkHostService in-place status card updates against FakeLarkServer', () => {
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
      await service.stateStore.flush()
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
      patchError?: { httpStatus: number; code: number; msg: string }
      sendErrors?: { msgType?: string; httpStatus: number; code: number; msg: string }[]
      persistState?: boolean
      onJournalRead?: (
        sessionId: string | undefined,
        options: JournalConnectorReplyReadOptions | undefined
      ) => void
      onJournalSent?: (keys: readonly { account: string; deliveryId: string }[]) => void
    } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-card-update-'))
    dirs.push(dir)
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      patchError: options.patchError,
      sendErrors: options.sendErrors
    })
    await server.start()
    servers.push(server)

    const listeners = new Set<ConversationWatchListener>()
    const linked = new Set<string>()
    const starts: { externalId: string; prompt: string }[] = []
    const rows: JournalConnectorReplyRow[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements methods called by LarkBridge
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
        linked.add(key.externalId)
        starts.push({ externalId: key.externalId, prompt: input.prompt })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async () => ({ outcome: 'accepted' as const }),
      answer: async () => ({ outcome: 'accepted' as const }),
      cancel: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam

    const journal: ConnectorReplyJournal = {
      read: async (sessionId, readOptions) => {
        options.onJournalRead?.(sessionId, readOptions)
        if (readOptions?.keys) {
          const wanted = new Set(readOptions.keys.map((k) => `${k.account}\0${k.deliveryId}`))
          return rows.filter((r) => wanted.has(`${r.account}\0${r.deliveryId}`))
        }
        return [...rows]
      },
      readOwed: async (account) =>
        rows.filter((r) => r.account === account && r.fill !== undefined),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        options.onJournalSent?.(keys)
        for (const k of keys) {
          const idx = rows.findIndex(
            (r) => r.account === k.account && r.deliveryId === k.deliveryId
          )
          if (idx !== -1) {
            rows.splice(idx, 1)
          }
        }
      }
    }

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })

    const statePath = options.persistState ? join(dir, 'lark-state.json') : ':memory:'
    const buildService = () => {
      const s = new LarkHostService({
        userDataPath: dir,
        getBots: () => [makeTestBot({ id: 'bot-scout', name: 'Scout' })],
        seam: () => seam,
        host: () => ({}),
        replyJournal: () => journal,
        credentialStore: credStore,
        stateStore: new LarkStateStore(statePath),
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: () => 1_700_000_000_000,
        outboxRetryBaseMs: 20
      })
      services.push(s)
      return s
    }
    const service = buildService()
    await service.start()
    await server.waitForClient(APP_SCOUT)

    const waitForPendingCard = (svc: LarkHostService, deliveryId: string) =>
      vi.waitFor(() => {
        const card = svc.stateStore
          .listPendingStatusCards(APP_SCOUT)
          .find((entry) => entry.deliveryIds.includes(deliveryId))
        expect(card).toBeDefined()
        return card!
      })
    const emit = (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    }
    return { dir, statePath, server, service, buildService, waitForPendingCard, starts, rows, emit }
  }

  it('updates the status card in place without recall on answered, stopped, failed, no_answer, >24KB, and group thread turns', async () => {
    const { server, service, waitForPendingCard, starts, rows, emit } = await createHarness()
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_inplace')

    const sendDm = (messageId: string, text: string) =>
      server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: 'oc_dm_inplace',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text })
        }
      })

    // 1) Normal DM answer: one send (Thinking/Stop) + one patch on the same messageId, no recall.
    await sendDm('om_dm_norm', 'hello scout')
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const normCard = server.ops.find(
      (op) => op.kind === 'send' && op.targetId === 'oc_dm_inplace' && op.content?.includes('Stop')
    )!
    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_norm',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_1',
      epoch: 'ep_1',
      messageId: 'm_norm',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_norm',
        prose: 'Hello back!',
        tookMs: 2_000,
        filledAt: 1_700_000_002_000
      }
    })
    service.repliesFilled()
    emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pane:1',
      turnId: 1,
      stopReason: 'success',
      stateOnly: true,
      at: 1_700_000_002_000
    })
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'patch' &&
            op.messageId === normCard.messageId &&
            op.content?.includes('Hello back!')
        )
      ).toBe(true)
    )
    const normPatch = server.ops.find(
      (op) => op.kind === 'patch' && op.messageId === normCard.messageId
    )!
    expect(normPatch.content).not.toContain('"tag":"button"')
    expect(normPatch.content).toContain('Scout · Took 2s')
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)

    // 2) Stop pressed, turn error, and no_answer update their status cards in place with no recall.
    const outcomes = [
      { msgId: 'om_dm_stop', outcome: 'cancelled' as const, expectedText: 'Stopped on Orca.' },
      {
        msgId: 'om_dm_err',
        outcome: 'failed' as const,
        expectedText: 'The agent on Orca stopped before it answered. Send again to retry.'
      },
      {
        msgId: 'om_dm_empty',
        outcome: 'no_answer' as const,
        expectedText: 'No reply was written. Ask again if you still need one.'
      }
    ]
    for (const [idx, item] of outcomes.entries()) {
      await sendDm(item.msgId, `prompt ${idx}`)
      const card = await waitForPendingCard(service, item.msgId)
      rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: item.msgId,
        conversation: { source: 'lark', externalId },
        sessionId: 'sess_1',
        epoch: 'ep_1',
        messageId: `m_${idx}`,
        queued: false,
        fill: {
          outcome: item.outcome,
          answerDeliveryId: item.msgId,
          filledAt: 1_700_000_010_000 + idx
        }
      })
      service.repliesFilled()
      await vi.waitFor(() =>
        expect(
          server.ops.some(
            (op) =>
              op.kind === 'patch' &&
              op.messageId === card.messageId &&
              op.content?.includes(item.expectedText)
          )
        ).toBe(true)
      )
      const patched = server.ops.findLast(
        (op) => op.kind === 'patch' && op.messageId === card.messageId
      )!
      expect(patched.content).not.toContain('"tag":"button"')
    }

    // 3) >24KB answer updates the status card in place with the summary card and posts reply.md.
    await sendDm('om_dm_long', 'write a very long report')
    const longCard = await waitForPendingCard(service, 'om_dm_long')
    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_long',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_1',
      epoch: 'ep_1',
      messageId: 'm_long',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_long',
        prose: 'L'.repeat(26_000),
        tookMs: 6_000,
        filledAt: 1_700_000_020_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(server.ops.some((op) => op.msgType === 'file')).toBe(true))
    expect(
      server.ops.some(
        (op) =>
          op.kind === 'patch' &&
          op.messageId === longCard.messageId &&
          op.content?.includes('reply.md') &&
          !op.content?.includes('"tag":"button"')
      )
    ).toBe(true)

    // 4) Group @mention thread uses the same path: patches its initial threaded status card in place.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_inplace',
        chat_id: 'oc_grp_1',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 check build' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(starts.some((s) => s.prompt === 'check build')).toBe(true))
    const grpExternalId = starts.find((s) => s.prompt === 'check build')!.externalId
    const grpCard = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_grp_inplace'
    )!
    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_grp_inplace',
      conversation: { source: 'lark', externalId: grpExternalId },
      sessionId: 'sess_grp',
      epoch: 'ep_1',
      messageId: 'm_grp',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_grp_inplace',
        prose: 'Build is green.',
        tookMs: 3_000,
        filledAt: 1_700_000_030_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'patch' &&
            op.messageId === grpCard.messageId &&
            op.content?.includes('Build is green.')
        )
      ).toBe(true)
    )
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('falls back to recall plus a new card when PATCH fails so no answer is lost', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, starts, rows } = await createHarness({
      patchError: {
        httpStatus: 400,
        code: 230031,
        msg: 'Message can only be modified within 14 days after sending.'
      }
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_patch_fail')

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_pf',
        chat_id: 'oc_dm_patch_fail',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'answer even if patch fails' })
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const statusCard = server.ops.find(
      (op) => op.kind === 'send' && op.targetId === 'oc_dm_patch_fail'
    )!

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_pf',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_pf',
      epoch: 'ep_1',
      messageId: 'm_pf',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_pf',
        prose: 'Fallback answer delivered.',
        tookMs: 3_000,
        filledAt: 1_700_000_003_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.messageId !== statusCard.messageId &&
            op.content?.includes('Fallback answer delivered.')
        )
      ).toBe(true)
    )
    expect(
      server.ops.filter((op) => op.kind === 'delete' && op.messageId === statusCard.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'patch')).toEqual([])
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('status card update failed'),
      expect.objectContaining({ appId: APP_SCOUT, messageId: statusCard.messageId })
    )
  })

  it('does not post a second summary card when a >24KB reply.md send fails after the status card was patched', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, starts, rows } = await createHarness({
      persistState: true,
      sendErrors: [{ msgType: 'file', httpStatus: 503, code: 503, msg: 'service unavailable' }]
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_b1')

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_b1',
        chat_id: 'oc_dm_b1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'write a long report' })
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const statusCard = server.ops.find((op) => op.kind === 'send' && op.targetId === 'oc_dm_b1')!

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_b1',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_b1',
      epoch: 'ep_1',
      messageId: 'm_b1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_b1',
        prose: 'R'.repeat(26_000),
        tookMs: 5_000,
        filledAt: 1_700_000_005_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.kind === 'send' && op.msgType === 'file')).toBe(true)
    )
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() => expect(service.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([]))

    // Only one summary update (the in-place PATCH), zero extra interactive sends, one reply.md file, zero recalls.
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === statusCard.messageId)
    ).toHaveLength(1)
    expect(
      server.ops.filter((op) => op.kind === 'send' && op.msgType === 'interactive')
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send' && op.msgType === 'file')).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('does not double an answer when journal.sent fails or the app restarts right after PATCH', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let failSentCount = 1
    let blockSent = false
    const crashAckReached = Promise.withResolvers<void>()
    const { server, service, buildService, waitForPendingCard, starts, rows } = await createHarness(
      {
        persistState: true,
        onJournalSent: () => {
          if (failSentCount > 0) {
            failSentCount -= 1
            throw new Error('journal_sent_failed')
          }
          if (blockSent) {
            crashAckReached.resolve()
            throw new Error('simulated_crash_before_ack')
          }
        }
      }
    )
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_b2')

    // 1) In-process retry after journal.sent throws once: retry skips re-patching and posts no second card.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_b2_retry',
        chat_id: 'oc_dm_b2',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'first question' })
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const card1 = server.ops.find((op) => op.kind === 'send' && op.targetId === 'oc_dm_b2')!

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_b2_retry',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_b2',
      epoch: 'ep_1',
      messageId: 'm_b2_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_b2_retry',
        prose: 'Delivered once after journal retry.',
        tookMs: 2_000,
        filledAt: 1_700_000_002_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() => expect(service.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([]))
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card1.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])

    // 2) Process stops right after PATCH before journal.sent succeeds, then a fresh LarkHostService boots from disk.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_b2_crash',
        chat_id: 'oc_dm_b2',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'second question' })
      }
    })
    const card2 = await waitForPendingCard(service, 'om_dm_b2_crash')

    blockSent = true
    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_b2_crash',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_b2',
      epoch: 'ep_1',
      messageId: 'm_b2_2',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_b2_crash',
        prose: 'Delivered once across restart.',
        tookMs: 3_000,
        filledAt: 1_700_000_006_000
      }
    })
    service.repliesFilled()
    await crashAckReached.promise
    // Stop immediately before any retry; the patched state was already flushed to lark-state.json.
    service.stop()
    await service.stateStore.flush()
    expect(rows).toHaveLength(1)
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card2.messageId)
    ).toHaveLength(1)

    blockSent = false
    const restarted = buildService()
    await restarted.start()
    await server.waitForClient(APP_SCOUT)
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() =>
      expect(restarted.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([])
    )

    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card2.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(2)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('does not ack or recall a patched answer card when persisting patch confirmation fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { statePath, server, service, waitForPendingCard, rows } = await createHarness({
      persistState: true
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_disk_fail')

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_disk_fail',
        chat_id: 'oc_dm_disk_fail',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check durability' })
      }
    })
    const card = await waitForPendingCard(service, 'om_dm_disk_fail')
    await service.stateStore.flush()

    // Break disk writes during the post-PATCH confirmation flush.
    const realFlush = service.stateStore.flush.bind(service.stateStore)
    let strictFlushCalls = 0
    vi.spyOn(service.stateStore, 'flush').mockImplementation(async (options) => {
      if (options?.throwOnError) {
        strictFlushCalls += 1
        if (strictFlushCalls === 1) {
          rmSync(statePath, { force: true })
          mkdirSync(statePath)
        }
      }
      return realFlush(options)
    })

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_disk_fail',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_disk',
      epoch: 'ep_1',
      messageId: 'm_disk',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_disk_fail',
        prose: 'Answer written even when disk glitches.',
        tookMs: 2_000,
        filledAt: 1_700_000_002_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(strictFlushCalls).toBeGreaterThanOrEqual(2))
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.kind === 'patch' && op.messageId === card.messageId)).toBe(
        true
      )
    )
    // While disk writes fail, the row stays unacked and the patched answer card is never recalled or doubled.
    expect(rows).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)

    // Restoring writability lets the retry flush confirmation, ack the journal, and drop the entry without recall.
    rmdirSync(statePath)
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() => expect(service.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([]))
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('uses at most one strict flush, O(1) card lookup during patch, and a key-filtered sweep read per reply', async () => {
    const journalReads: {
      sessionId: string | undefined
      options: JournalConnectorReplyReadOptions | undefined
    }[] = []
    const { server, service, waitForPendingCard, rows } = await createHarness({
      persistState: true,
      onJournalRead: (sessionId, options) => {
        journalReads.push({ sessionId, options })
      }
    })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_perf')

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_perf_1',
        chat_id: 'oc_dm_perf',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check flush and sweep cost' })
      }
    })
    const card = await waitForPendingCard(service, 'om_dm_perf_1')
    await service.stateStore.flush()

    const flushSpy = vi.spyOn(service.stateStore, 'flush')
    const listSpy = vi.spyOn(service.stateStore, 'listPendingStatusCards')

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_dm_perf_1',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_perf',
      epoch: 'ep_1',
      messageId: 'm_perf_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_dm_perf_1',
        prose: 'Single flush and filtered sweep.',
        tookMs: 2_000,
        filledAt: 1_700_000_002_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() =>
      expect(service.stateStore.getPendingStatusCard(APP_SCOUT, card.messageId)).toBeUndefined()
    )

    const strictFlushes = flushSpy.mock.calls.filter(([opts]) => opts?.throwOnError === true)
    expect(strictFlushes).toHaveLength(1)
    expect(journalReads).toEqual([
      {
        sessionId: undefined,
        options: {
          keys: [{ account: larkReplyAccount(APP_SCOUT), deliveryId: 'om_dm_perf_1' }]
        }
      }
    ])
    // Once to claim the turn's card (scoped to externalId) and once for the post-ack sweep; never inside patch.
    expect(listSpy.mock.calls).toEqual([[APP_SCOUT, externalId], [APP_SCOUT]])
  })
})
