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
import { readJournalDomainItems } from '../native-chat/agent-session-journal/journal-sql-item-reads'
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
  const recordAlias = (providerItemId: string, messageId: string) => {
    db.prepare(
      `INSERT OR REPLACE INTO journal_item_aliases(session_id,epoch,provider_item_id,item_id,echo_declared)
       VALUES(?,?,?,?,0)`
    ).run(SESSION_ID, TARGET.epoch, providerItemId, agentJournalSubmissionKey(messageId))
  }
  const canonicalItemIds = async (itemIds: readonly string[]) => {
    const res = readJournalDomainItems(db, TARGET, { kind: 'canonical-item-ids', itemIds })
    if (res.kind !== 'canonical-item-ids') {
      throw new Error(`unexpected journal read result: ${res.kind}`)
    }
    return res.items
  }
  const messageItem = (messageId: string) =>
    readJournalDomainDispatchItem(db, TARGET, agentJournalSubmissionKey(messageId))!.item
  return { db, journal, admit, recordAlias, canonicalItemIds, messageItem }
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

  /** Runs a pre-restart Lark DM that opens a Claude-aliased turn, then stops service1 + closes SQLite. */
  async function runUntilMidTurnRestart(input: {
    dirPrefix: string
    inboundMessageId: string
    admittedMessageId: string
    cutAlias: string
    prompt: string
  }) {
    const dir = mkdtempSync(join(tmpdir(), input.dirPrefix))
    dirs.push(dir)
    const { server, credStore } = await bootServerAndCreds(dir)
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const run1 = openSqliteJournal(dir)
    dbs.push(run1.db)

    let admitted = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements methods invoked by LarkBridge
    const seam1 = {
      watch: () => () => {},
      linkedChat: () => null,
      start: async (
        _host: unknown,
        key: { source: 'lark'; externalId: string },
        deliveryId: string,
        req: { prompt: string; reply?: { account: string } }
      ) => {
        run1.admit(input.admittedMessageId, {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: req.prompt }],
          origin: 'connector',
          connectorConversation: key,
          connectorDelivery: { account: req.reply!.account, conversation: key, deliveryId }
        })
        run1.recordAlias(input.cutAlias, input.admittedMessageId)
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
        message_id: input.inboundMessageId,
        chat_id: CHAT_ID,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: input.prompt })
      }
    })
    await vi.waitFor(() => expect(admitted).toBe(true))

    const statusCardOp = server.ops.find(
      (op) => op.kind === 'send' && op.content?.includes('Working…') && op.content?.includes('Stop')
    )
    expect(statusCardOp).toBeDefined()
    const preRestartStatusCardId = statusCardOp!.messageId

    service1.stop()
    await service1.stateStore.flush()
    run1.db.close()

    return { dir, server, bot, preRestartStatusCardId }
  }

  /** Reopens SQLite + lark-state.json and wires ConnectorReplyRecovery backed by real journal_item_aliases. */
  async function bootAfterRestart(input: {
    dir: string
    server: FakeLarkServer
    bot: ReturnType<typeof makeTestBot>
    admittedMessageId: string
    cutTurnId: string
    cutAlias: string
    continuationsSettled: Promise<unknown>
  }) {
    const run2 = openSqliteJournal(input.dir)
    dbs.push(run2.db)

    const items: AgentJournalRenderItem[] = [
      run2.messageItem(input.admittedMessageId),
      {
        itemId: `legacy:claude:${input.cutTurnId}`,
        revision: 2,
        sequence: 20,
        observedAt: NOW + 1_000,
        body: {
          kind: 'turn',
          turnId: input.cutTurnId,
          state: 'interrupted',
          startedAt: NOW + 500,
          userItemId: input.cutAlias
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
        canonicalItemIds: run2.canonicalItemIds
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
      continuationsSettled: input.continuationsSettled
    })
    setConnectorClaimSource((sessionId, cut) => recovery.claimFor(sessionId, cut))

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam only implements watch
    const seam2 = { watch: () => () => {} } as unknown as ExternalConversationSeam
    service2 = new LarkHostService({
      userDataPath: input.dir,
      getBots: () => [input.bot],
      seam: () => seam2,
      host: () => ({}),
      replyJournal: () => run2.journal,
      credentialStore: new LarkCredentialStore(join(input.dir, 'apps.enc')),
      stateStore: new LarkStateStore(join(input.dir, 'lark-state.json')),
      isEnabled: () => true,
      domainOverride: input.server.baseUrl,
      now: () => NOW + 5_000
    })
    services.push(service2)
    await service2.start()
    await input.server.waitForClient(APP_SCOUT)

    return { run2, items, recovery, service2 }
  }

  it('folds the pre-restart Thinking/Stop card and posts the auto-resumed reply as a new message without recalling it', async () => {
    const cutAlias = 'claude:sess-restart-1:turn-cut-1'
    const resumeAlias = 'claude:sess-restart-1:turn-resumed-2'
    const { dir, server, bot, preRestartStatusCardId } = await runUntilMidTurnRestart({
      dirPrefix: 'lark-restart-',
      inboundMessageId: 'om_dm_lighthouse_1',
      admittedMessageId: 'm-before-restart',
      cutAlias,
      prompt: 'Write a short story about a lighthouse keeper.'
    })

    const launchSettled = Promise.withResolvers<void>()
    const { run2, items, recovery } = await bootAfterRestart({
      dir,
      server,
      bot,
      admittedMessageId: 'm-before-restart',
      cutTurnId: 'turn-cut-1',
      cutAlias,
      continuationsSettled: launchSettled.promise
    })

    await recovery.boot()
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])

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
    run2.recordAlias(resumeAlias, 'c-after-restart')
    launchSettled.resolve()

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
          userItemId: resumeAlias
        }
      }
    )
    await recovery.boot()

    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.messageId !== preRestartStatusCardId &&
            op.content?.includes('The lighthouse beam cut through the winter gale.')
        )
      ).toBe(true)
    )

    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
    const answerSends = server.ops.filter(
      (op) => op.kind === 'send' && op.messageId !== preRestartStatusCardId
    )
    expect(answerSends).toHaveLength(1)
    expect(answerSends[0]!.content).toContain('The lighthouse beam cut through the winter gale.')
    expect(answerSends[0]!.content).not.toContain('stopped before it answered')
    const patchOps = server.ops.filter(
      (op) => op.kind === 'patch' && op.messageId === preRestartStatusCardId
    )
    expect(patchOps).toHaveLength(1)
    expect(patchOps[0]!.content).toContain('Done')
    expect(patchOps[0]!.content).not.toContain('"tag":"button"')
    expect(patchOps[0]!.content).not.toContain('The lighthouse beam cut through the winter gale.')

    recovery.dispose()
  })

  it.each([
    ['stopped', 'cancellation' as const, 'Stopped', false],
    [
      'failed',
      'failure' as const,
      'Claude ran into an error, so Scout stopped. Send again to retry.',
      true
    ]
  ])(
    'settles the pre-restart card cleanly without recall when a resumed turn is %s',
    async (_label, outcome, expectedText, postsNewMessage) => {
      const cutAlias = `claude:sess-restart-${outcome}:turn-cut`
      const resumeAlias = `claude:sess-restart-${outcome}:turn-resumed`
      const inboundMessageId = `om_dm_${outcome}_1`
      const admittedMessageId = `m-${outcome}-1`
      const continuationId = `c-${outcome}-1`
      const { dir, server, bot, preRestartStatusCardId } = await runUntilMidTurnRestart({
        dirPrefix: `lark-restart-${outcome}-`,
        inboundMessageId,
        admittedMessageId,
        cutAlias,
        prompt: 'Run the report.'
      })

      const launchSettled = Promise.withResolvers<void>()
      const { run2, items, recovery } = await bootAfterRestart({
        dir,
        server,
        bot,
        admittedMessageId,
        cutTurnId: 'turn-cut',
        cutAlias,
        continuationsSettled: launchSettled.promise
      })

      const { body: continuationBody } = await continuationEnvelopeOf(
        SESSION_ID,
        2,
        { work: { id: 'turn-cut' } },
        continuationId
      )
      expect(continuationBody.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual([
        inboundMessageId
      ])
      run2.admit(continuationId, continuationBody)
      run2.recordAlias(resumeAlias, continuationId)
      launchSettled.resolve()

      items.push(run2.messageItem(continuationId), {
        itemId: `legacy:claude:turn-${outcome}`,
        revision: 2,
        sequence: 31,
        observedAt: NOW + 6_500,
        body: {
          kind: 'turn',
          turnId: `turn-${outcome}`,
          state: 'completed',
          outcome,
          startedAt: NOW + 5_500,
          completedAt: NOW + 6_500,
          userItemId: resumeAlias
        }
      })
      await recovery.boot()

      await vi.waitFor(() =>
        expect(
          server.ops.some(
            (op) =>
              (postsNewMessage
                ? op.kind === 'send' && op.messageId !== preRestartStatusCardId
                : op.kind === 'patch' && op.messageId === preRestartStatusCardId) &&
              op.content?.includes(expectedText)
          )
        ).toBe(true)
      )

      expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
      const extraSends = server.ops.filter(
        (op) => op.kind === 'send' && op.messageId !== preRestartStatusCardId
      )
      expect(extraSends).toHaveLength(postsNewMessage ? 1 : 0)
      const patchOps = server.ops.filter(
        (op) => op.kind === 'patch' && op.messageId === preRestartStatusCardId
      )
      expect(patchOps).toHaveLength(1)
      expect(patchOps[0]!.content).not.toContain('"tag":"button"')
      if (postsNewMessage) {
        expect(patchOps[0]!.content).toContain('Failed')
        expect(extraSends[0]!.content).toContain(expectedText)
      } else {
        expect(patchOps[0]!.content).toContain('Stopped')
        expect(patchOps[0]!.content).not.toContain('Stopped on Orca.')
      }

      recovery.dispose()
    }
  )

  it('folds the pre-restart card and posts a new message when an uncontinued restart cut resolves as interrupted', async () => {
    const cutAlias = 'claude:sess-2:turn-uncontinued-1'
    const { dir, server, bot, preRestartStatusCardId } = await runUntilMidTurnRestart({
      dirPrefix: 'lark-restart-uncontinued-',
      inboundMessageId: 'om_dm_uncontinued_1',
      admittedMessageId: 'm-uncontinued-1',
      cutAlias,
      prompt: 'Check deploys.'
    })

    const { recovery } = await bootAfterRestart({
      dir,
      server,
      bot,
      admittedMessageId: 'm-uncontinued-1',
      cutTurnId: 'turn-uncontinued-1',
      cutAlias,
      continuationsSettled: Promise.resolve()
    })

    await recovery.boot()

    await vi.waitFor(() =>
      expect(
        server.ops.some(
          (op) =>
            op.kind === 'send' &&
            op.messageId !== preRestartStatusCardId &&
            op.content?.includes('ran into an error, so Scout stopped.')
        )
      ).toBe(true)
    )
    expect(
      server.ops.some(
        (op) =>
          op.kind === 'patch' &&
          op.messageId === preRestartStatusCardId &&
          op.content?.includes('Failed')
      )
    ).toBe(true)
    expect(server.ops.filter((op) => op.kind === 'delete')).toEqual([])
    recovery.dispose()
  })

  it('sweeps an orphaned pre-restart status card whose delivery is no longer in the reply journal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-restart-orphan-'))
    dirs.push(dir)
    const { server } = await bootServerAndCreds(dir)
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })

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

    await vi.waitFor(() => {
      expect(
        server.ops.filter((op) => op.kind === 'delete' && op.messageId === 'om_orphan_card_1')
      ).toHaveLength(1)
      expect(service2.stateStore.listPendingStatusCards(APP_SCOUT)).toEqual([])
    })
  })
})
