import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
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
      outboxRetryBaseMs?: number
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
      receipts: { known: () => false },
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
      read: async () => [...rows],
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
        outboxRetryBaseMs: options.outboxRetryBaseMs ?? 20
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
          .find((entry) => entry.deliveryIds.includes(deliveryId) && !entry.unsent)
        expect(card).toBeDefined()
        return card!
      })
    const emit = (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    }
    const pushDm = (chatId: string, messageId: string, text: string) =>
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
    const pushFill = (
      externalId: string,
      deliveryId: string,
      fill: Partial<NonNullable<JournalConnectorReplyRow['fill']>> & {
        outcome: NonNullable<JournalConnectorReplyRow['fill']>['outcome']
      }
    ) => {
      rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId,
        conversation: { source: 'lark', externalId },
        sessionId: `sess_${deliveryId}`,
        epoch: 'ep_1',
        messageId: `m_${deliveryId}`,
        queued: false,
        fill: { answerDeliveryId: deliveryId, filledAt: 1_700_000_002_000, ...fill }
      })
    }
    return {
      dir,
      statePath,
      server,
      service,
      buildService,
      waitForPendingCard,
      pushDm,
      pushFill,
      starts,
      rows,
      emit
    }
  }

  it('does not double an answer when journal.sent fails or the app restarts right after fold + post', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let failSentCount = 1
    let blockSent = false
    const crashAckReached = Promise.withResolvers<void>()
    const { server, service, buildService, waitForPendingCard, pushDm, pushFill, starts, rows } =
      await createHarness({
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
      })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_b2')

    // 1) In-process retry after journal.sent throws once: retry skips re-patching and uuid deduplicates the answer card.
    await pushDm('oc_dm_b2', 'om_dm_b2_retry', 'first question')
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const card1 = server.ops.find((op) => op.kind === 'send' && op.targetId === 'oc_dm_b2')!

    pushFill(externalId, 'om_dm_b2_retry', {
      outcome: 'answered',
      prose: 'Delivered once after journal retry.',
      tookMs: 2_000
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() => expect(service.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([]))
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card1.messageId)
    ).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(2)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])

    // 2) Process stops right after fold + post before journal.sent succeeds, then a fresh LarkHostService boots from disk.
    await pushDm('oc_dm_b2', 'om_dm_b2_crash', 'second question')
    const card2 = await waitForPendingCard(service, 'om_dm_b2_crash')

    blockSent = true
    pushFill(externalId, 'om_dm_b2_crash', {
      outcome: 'answered',
      prose: 'Delivered once across restart.',
      tookMs: 3_000,
      filledAt: 1_700_000_006_000
    })
    service.repliesFilled()
    await crashAckReached.promise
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
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(4)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })

  it('resumes after a restart between fold and post without re-patching or losing the answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const sendErrors: { msgType?: string; httpStatus: number; code: number; msg: string }[] = []
    const { server, service, buildService, waitForPendingCard, pushDm, pushFill, rows } =
      await createHarness({ persistState: true, sendErrors, outboxRetryBaseMs: 60_000 })
    const externalId = larkConversationExternalId(APP_SCOUT, 'oc_dm_mid')

    await pushDm('oc_dm_mid', 'om_dm_mid', 'third question')
    const card = await waitForPendingCard(service, 'om_dm_mid')
    // Next POST (the new answer card) fails transiently with 503 after the fold PATCH succeeds.
    sendErrors.push({
      msgType: 'interactive',
      httpStatus: 503,
      code: 503,
      msg: 'unavailable before restart'
    })
    pushFill(externalId, 'om_dm_mid', {
      outcome: 'answered',
      prose: 'Posted after restart between fold and post.',
      tookMs: 5_000,
      filledAt: 1_700_000_005_000
    })
    service.repliesFilled()

    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) => op.kind === 'patch' && op.messageId === card.messageId)
      ).toHaveLength(1)
    )
    await vi.waitFor(() => expect(sendErrors).toHaveLength(0))
    service.stop()
    await service.stateStore.flush()
    expect(rows).toHaveLength(1)
    expect(server.ops.filter((op) => op.kind === 'send')).toHaveLength(1)

    const restarted = buildService()
    await restarted.start()
    await server.waitForClient(APP_SCOUT)
    await vi.waitFor(() => expect(rows).toEqual([]))
    await vi.waitFor(() =>
      expect(restarted.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([])
    )
    expect(
      server.ops.filter((op) => op.kind === 'patch' && op.messageId === card.messageId)
    ).toHaveLength(1)
    const answerSends = server.ops.filter(
      (op) => op.kind === 'send' && op.messageId !== card.messageId
    )
    expect(answerSends).toHaveLength(1)
    expect(answerSends[0]!.content).toContain('Posted after restart between fold and post.')
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
  })
})
