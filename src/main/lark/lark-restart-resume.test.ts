import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyCutJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { conversationReplyFill } from '../external-conversations/external-conversation-reply-fill'
import { ConnectorReplyRecovery } from '../external-conversations/external-conversation-reply-recovery'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  cutJournalConnectorReplies,
  fillJournalConnectorReplies,
  holdJournalConnectorRepliesForRetry,
  recutJournalConnectorReplies,
  releaseJournalConnectorClaim,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { readJournalDomainDispatchItem } from '../native-chat/agent-session-journal/journal-domain-dispatch-placement'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { setConnectorClaimSource } from '../native-chat/agent-session-wire/recovery/structured-agent-session-connector-claims'
import { continuationEnvelopeOf } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'
import Database from '../sqlite/sync-database'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_f0e1d2c3b4a50099'
const CHAT_ID = 'oc_restart_dm_1'
const OWNER_OPEN_ID = 'ou_owner_nora'
const BOT_OPEN_ID = 'ou_bot_scout_99'
const SESSION_ID = 'chat-restart-1'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const NOW = 1_800_000_000_000
const TARGET = { sessionId: SESSION_ID, epoch: 'e' }
const FACTS = {
  identity: {
    sessionId: SESSION_ID,
    workspaceId: 'ws-1',
    hostId: 'host-1',
    agent: 'claude' as const,
    providerHandle: null
  }
}

function openSqliteJournal(dir: string) {
  const db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT OR IGNORE INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('ws-1',?,'e',10,1)`
  ).run(SESSION_ID)
  const journal: ConnectorReplyCutJournal = {
    read: async (sessionId) =>
      readJournalConnectorReplies(db).filter(
        (row) => sessionId === undefined || row.sessionId === sessionId
      ),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(db, account, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, NOW) > 0,
    sent: async (keys) => sentJournalConnectorReplies(db, keys, NOW),
    cut: async (rows) => cutJournalConnectorReplies(db, rows) > 0,
    recut: async (claim, cut, failure) => recutJournalConnectorReplies(db, claim, cut, failure) > 0,
    releaseClaim: async (claim) => releaseJournalConnectorClaim(db, claim) > 0,
    holdForRetry: async (rows) => holdJournalConnectorRepliesForRetry(db, rows) > 0
  }
  const admit = (messageId: string, body: AgentJournalMessageItem) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      applyJournalDomainSubmission(
        db,
        dir,
        TARGET,
        {
          kind: 'submission',
          input: {
            clientMessageId: messageId,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint(SESSION_ID, body),
            fence: 1,
            handoverRecorded: true,
            origin: 'client',
            source: { kind: 'user' }
          }
        },
        FACTS,
        NOW
      )
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const messageItem = (messageId: string) =>
    readJournalDomainDispatchItem(db, TARGET, agentJournalSubmissionKey(messageId))!.item
  return { db, journal, admit, messageItem }
}

describe('Lark mid-turn restart recovery (fake WS/REST + real SQLite reply journal)', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  const dbs: Database[] = []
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
    setConnectorClaimSource(null)
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const s of services.splice(0)) {
      s.stop()
      await s.stateStore.flush()
    }
    for (const db of dbs.splice(0)) {
      try {
        db.close()
      } catch {}
    }
    for (const srv of servers.splice(0)) {
      await srv.close()
    }
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true })
    }
  })

  async function bootServerAndCreds(dir: string) {
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_restart_test',
      botOpenId: BOT_OPEN_ID,
      botName: 'Scout'
    })
    await server.start()
    servers.push(server)

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_restart_test',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'Scout'
    })
    return { server, credStore }
  }

  it('closes the pre-restart Thinking/Stop card and posts the auto-resumed reply exactly once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-restart-'))
    dirs.push(dir)
    const { server, credStore } = await bootServerAndCreds(dir)
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })

    // --- Run 1: inbound DM arrives, status card is posted, message is admitted, Claude turn starts ---
    const run1 = openSqliteJournal(dir)
    dbs.push(run1.db)

    let admittedMessageId: string | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements methods invoked by LarkBridge
    const seam1 = {
      watch: () => () => {},
      linkedChat: () => null,
      start: async (
        _host: unknown,
        key: { source: 'lark'; externalId: string },
        deliveryId: string,
        input: { prompt: string; reply?: { account: string } }
      ) => {
        admittedMessageId = 'm-before-restart'
        run1.admit(admittedMessageId, {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: input.prompt }],
          origin: 'connector',
          connectorConversation: key,
          connectorDelivery: {
            account: input.reply!.account,
            conversation: key,
            deliveryId
          }
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      }
    } as unknown as ExternalConversationSeam

    const service1 = new LarkHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam1,
      host: () => ({}),
      replyJournal: () => run1.journal,
      credentialStore: credStore,
      stateStore: new LarkStateStore(join(dir, 'lark-state.json')),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => NOW
    })
    services.push(service1)
    await service1.start()
    await server.waitForClient(APP_SCOUT)

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_lighthouse_1',
        chat_id: CHAT_ID,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'Write a short story about a lighthouse keeper.' })
      }
    })
    await vi.waitFor(() => expect(admittedMessageId).toBe('m-before-restart'))

    const statusCardOp = server.ops.find(
      (op) =>
        op.kind === 'send' && op.content?.includes('Thinking…') && op.content?.includes('Stop')
    )
    expect(statusCardOp).toBeDefined()
    const preRestartStatusCardId = statusCardOp!.messageId

    // Simulate abrupt mid-turn restart: stop Run 1 and close SQLite.
    service1.stop()
    await service1.stateStore.flush()
    run1.db.close()

    // --- Run 2: reopen SQLite + lark-state.json, auto-resume the interrupted Claude-aliased turn ---
    const run2 = openSqliteJournal(dir)
    dbs.push(run2.db)

    const claudeCutAlias = 'claude:sess-restart-1:turn-cut-1'
    const claudeResumeAlias = 'claude:sess-restart-1:turn-resumed-2'
    const aliases: Record<string, string> = {
      [claudeCutAlias]: agentJournalSubmissionKey('m-before-restart'),
      [claudeResumeAlias]: agentJournalSubmissionKey('c-after-restart')
    }
    const items: AgentJournalRenderItem[] = [
      run2.messageItem('m-before-restart'),
      {
        itemId: 'legacy:claude:turn-cut-1',
        revision: 2,
        sequence: 20,
        observedAt: NOW + 1_000,
        body: {
          kind: 'turn',
          turnId: 'turn-cut-1',
          state: 'interrupted',
          startedAt: NOW + 500,
          userItemId: claudeCutAlias
        }
      }
    ]
    const observers: (() => void)[] = []
    const chat = {
      conversation: async () => ({}),
      journalReads: async () => ({
        operationWindow: async () => ({
          snapshot: {
            sessionId: SESSION_ID,
            cursor: { epoch: 'e', sequence: 99 },
            items,
            submissions: []
          },
          complete: true
        }),
        canonicalItemIds: async (ids: readonly string[]) =>
          ids.map((itemId) => ({ itemId, canonicalItemId: aliases[itemId] ?? itemId }))
      }),
      observeJournalPublications: (_sessionId: string, observer: () => void) => {
        observers.push(observer)
        return () => {
          const i = observers.indexOf(observer)
          if (i !== -1) {
            observers.splice(i, 1)
          }
        }
      }
    }

    let service2!: LarkHostService
    const filled = () => service2?.repliesFilled()
    const fill = conversationReplyFill(() => run2.journal, filled)
    const launchSettled = Promise.withResolvers<void>()
    const recovery = new ConnectorReplyRecovery({
      journal: () => run2.journal,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat implements only ReplyRecoveryChat
      chat: () => chat as never,
      hasSession: () => true,
      isBot: () => true,
      agentOf: () => 'claude',
      fillTurn: fill,
      filled,
      continuationsSettled: launchSettled.promise
    })
    setConnectorClaimSource((sessionId, cut) => recovery.claimFor(sessionId, cut))

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements watch
    const seam2 = { watch: () => () => {} } as unknown as ExternalConversationSeam
    service2 = new LarkHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam2,
      host: () => ({}),
      replyJournal: () => run2.journal,
      credentialStore: new LarkCredentialStore(join(dir, 'apps.enc')),
      stateStore: new LarkStateStore(join(dir, 'lark-state.json')),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => NOW + 5_000
    })
    services.push(service2)
    await service2.start()
    await server.waitForClient(APP_SCOUT)

    // Boot recovery before launch continuation finishes: nothing closed yet, status card still live.
    await recovery.boot()
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])

    // Auto-resume builds continuation envelope through the real claim path and admits it.
    const { body: continuationBody } = await continuationEnvelopeOf(
      SESSION_ID,
      2,
      { work: { id: 'turn-cut-1' } },
      'c-after-restart'
    )
    expect(continuationBody.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual([
      'om_dm_lighthouse_1'
    ])
    run2.admit('c-after-restart', continuationBody)
    launchSettled.resolve()

    // Resumed Claude turn finishes with the full story.
    items.push(
      run2.messageItem('c-after-restart'),
      {
        itemId: 'said-resumed-2',
        revision: 1,
        sequence: 30,
        observedAt: NOW + 6_000,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'The lighthouse beam cut through the winter gale.' }]
        },
        turnScope: { kind: 'turn', turnItemId: 'legacy:claude:turn-resumed-2' }
      },
      {
        itemId: 'legacy:claude:turn-resumed-2',
        revision: 2,
        sequence: 31,
        observedAt: NOW + 6_500,
        body: {
          kind: 'turn',
          turnId: 'turn-resumed-2',
          state: 'completed',
          outcome: 'success',
          startedAt: NOW + 5_500,
          completedAt: NOW + 6_500,
          userItemId: claudeResumeAlias
        }
      }
    )
    await recovery.boot()

    // Wait for LarkReplyDrainer to recall the old Thinking.../Stop card and post the resumed answer.
    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.content?.includes('The lighthouse beam cut through the winter gale.')
        )
      ).toBe(true)
    )

    // 1. Pre-restart Thinking.../Stop card was deleted (not orphaned).
    expect(
      server.ops.filter((op) => op.kind === 'delete' && op.messageId === preRestartStatusCardId)
    ).toHaveLength(1)

    // 2. Resumed answer posted exactly once; never posted "stopped before it answered".
    const answerOps = server.ops.filter(
      (op) => op.kind === 'send' && op.messageId !== preRestartStatusCardId
    )
    expect(answerOps).toHaveLength(1)
    expect(answerOps[0]!.content).toContain('The lighthouse beam cut through the winter gale.')
    expect(answerOps[0]!.content).not.toContain('stopped before it answered')

    recovery.dispose()
  })

  it('recalls the pre-restart status card when an uncontinued restart cut resolves as interrupted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-restart-uncontinued-'))
    dirs.push(dir)
    const { server, credStore } = await bootServerAndCreds(dir)
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })

    const run1 = openSqliteJournal(dir)
    dbs.push(run1.db)

    let admitted = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test seam
    const seam1 = {
      watch: () => () => {},
      linkedChat: () => null,
      start: async (
        _host: unknown,
        key: { source: 'lark'; externalId: string },
        deliveryId: string,
        input: { prompt: string; reply?: { account: string } }
      ) => {
        run1.admit('m-uncontinued-1', {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: input.prompt }],
          origin: 'connector',
          connectorConversation: key,
          connectorDelivery: { account: input.reply!.account, conversation: key, deliveryId }
        })
        admitted = true
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      }
    } as unknown as ExternalConversationSeam

    const service1 = new LarkHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam1,
      host: () => ({}),
      replyJournal: () => run1.journal,
      credentialStore: credStore,
      stateStore: new LarkStateStore(join(dir, 'lark-state.json')),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => NOW
    })
    services.push(service1)
    await service1.start()
    await server.waitForClient(APP_SCOUT)

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_uncontinued_1',
        chat_id: CHAT_ID,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'Check deploys.' })
      }
    })
    await vi.waitFor(() => expect(admitted).toBe(true))
    const preRestartStatusCardId = server.ops.find(
      (op) => op.kind === 'send' && op.content?.includes('Thinking…')
    )!.messageId

    service1.stop()
    await service1.stateStore.flush()
    run1.db.close()

    const run2 = openSqliteJournal(dir)
    dbs.push(run2.db)
    const items: AgentJournalRenderItem[] = [
      run2.messageItem('m-uncontinued-1'),
      {
        itemId: 'legacy:claude:turn-uncontinued-1',
        revision: 2,
        sequence: 20,
        observedAt: NOW + 1_000,
        body: {
          kind: 'turn',
          turnId: 'turn-uncontinued-1',
          state: 'interrupted',
          startedAt: NOW + 500,
          userItemId: 'claude:sess-2:turn-uncontinued-1'
        }
      }
    ]
    const chat = {
      conversation: async () => ({}),
      journalReads: async () => ({
        operationWindow: async () => ({
          snapshot: {
            sessionId: SESSION_ID,
            cursor: { epoch: 'e', sequence: 99 },
            items,
            submissions: []
          },
          complete: true
        }),
        canonicalItemIds: async (ids: readonly string[]) =>
          ids.map((itemId) => ({
            itemId,
            canonicalItemId:
              itemId === 'claude:sess-2:turn-uncontinued-1'
                ? agentJournalSubmissionKey('m-uncontinued-1')
                : itemId
          }))
      }),
      observeJournalPublications: () => () => {}
    }

    let service2!: LarkHostService
    const filled = () => service2?.repliesFilled()
    const recovery = new ConnectorReplyRecovery({
      journal: () => run2.journal,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat implements only ReplyRecoveryChat
      chat: () => chat as never,
      hasSession: () => true,
      isBot: () => true,
      agentOf: () => 'claude',
      fillTurn: conversationReplyFill(() => run2.journal, filled),
      filled,
      continuationsSettled: Promise.resolve()
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements watch
    const seam2 = { watch: () => () => {} } as unknown as ExternalConversationSeam
    service2 = new LarkHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam2,
      host: () => ({}),
      replyJournal: () => run2.journal,
      credentialStore: new LarkCredentialStore(join(dir, 'apps.enc')),
      stateStore: new LarkStateStore(join(dir, 'lark-state.json')),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => NOW + 5_000
    })
    services.push(service2)
    await service2.start()
    await server.waitForClient(APP_SCOUT)

    await recovery.boot()

    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) => op.kind === 'send' && op.content?.includes('stopped before it answered')
        )
      ).toBe(true)
    )
    expect(
      server.ops.filter((op) => op.kind === 'delete' && op.messageId === preRestartStatusCardId)
    ).toHaveLength(1)
    recovery.dispose()
  })

  it('sweeps an orphaned pre-restart status card whose delivery is no longer in the reply journal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-restart-orphan-'))
    dirs.push(dir)
    const { server } = await bootServerAndCreds(dir)
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })

    // Pre-seed state as if Orca crashed right after posting the card, before seam admission wrote an outbox row.
    const seeded = new LarkStateStore(join(dir, 'lark-state.json'))
    await seeded.load()
    seeded.upsertPendingStatusCard({
      appId: APP_SCOUT,
      externalId: `${APP_SCOUT}:${CHAT_ID}`,
      messageId: 'om_orphan_card_1',
      deliveryIds: ['om_unadmitted_msg_1'],
      createdAt: NOW
    })
    await seeded.flush()
    seeded.close()

    const run2 = openSqliteJournal(dir)
    dbs.push(run2.db)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements watch
    const seam2 = { watch: () => () => {} } as unknown as ExternalConversationSeam
    const service2 = new LarkHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam2,
      host: () => ({}),
      replyJournal: () => run2.journal,
      credentialStore: new LarkCredentialStore(join(dir, 'apps.enc')),
      stateStore: new LarkStateStore(join(dir, 'lark-state.json')),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => NOW + 5_000
    })
    services.push(service2)
    await service2.start()
    await server.waitForClient(APP_SCOUT)

    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) => op.kind === 'delete' && op.messageId === 'om_orphan_card_1')
      ).toHaveLength(1)
    )
    expect(service2.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([])
  })
})
