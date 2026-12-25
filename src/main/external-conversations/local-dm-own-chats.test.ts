import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botConversations } from '../bots/bot-conversations'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { createIMessageBridge } from '../imessage/imessage-bridge'
import { disconnect as disconnectIMessage } from '../imessage/imessage-state'
import { workerCommands } from '../imessage/imessage-worker'
import {
  fixture as imessageFixture,
  start as imessageStart
} from '../imessage/self-chat.test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { LarkRestClient } from '../lark/lark-rest-client'
import { LarkStateStore } from '../lark/lark-state-store'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  enqueueFilledJournalConnectorReply,
  fillJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { readJournalDomainDispatchItem } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch-placement'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { structuredMailMessage } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import Database from '../sqlite/sync-database'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import { TelegramCredentialStore } from '../telegram/telegram-credential-store'
import { TelegramHostService } from '../telegram/telegram-host-service'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import {
  chatMailPlace,
  findLink,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { ExternalConversationSeam } from './external-conversation-seam'
import { LocalTurnReplyQueue } from './local-turn-reply-queue'

vi.mock('../imessage/imessage-switch', () => ({ requireIMessageHost: () => {} }))

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const BASE_NOW = 1_700_000_000_000
const FOLDER_ID = 'folder-scout'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const HOME_CHAT_ID = testOrcaSessionId('00000000')
const LARK_APP_ID = 'cli_a1b2c3d4e5f69901'
const TG_BOT_ID = '810101'
const TG_TOKEN = `${TG_BOT_ID}:TEST_ONLY_own_dm_chats_${'a'.repeat(16)}`

const scoutBot = (members: Bot['members'] = []) =>
  makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: FOLDER_ID, members })

type CompletionListener = Parameters<ConversationChat['subscribeTurnCompletions']>[0]

function createRealSeamHarness(bot: Bot, onFilled: () => void) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-local-dm-'))
  const journalPath = join(dir, 'journal.db')
  const openJournalDb = () => {
    const db = new Database(journalPath)
    migrateJournalDomainSchema(db)
    ensureAgentSessionAttachmentClaimTables(db)
    return db
  }
  let journalDb = openJournalDb()
  const orchDb = new OrchestrationDb(':memory:')
  let nowMs = BASE_NOW
  let nextChatSeq = 1
  let nextTurnSeq = 1
  type SessionState = {
    items: AgentJournalRenderItem[]
    submissions: AgentJournalSubmission[]
    seq: number
    lastMessageId?: string
  }
  const sessions = new Map<string, SessionState>()
  const ensureSession = (sessionId: string): SessionState => {
    let state = sessions.get(sessionId)
    if (!state) {
      state = { items: [], submissions: [], seq: 1 }
      sessions.set(sessionId, state)
      journalDb
        .prepare(
          "INSERT OR IGNORE INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?, ?, 'e1', 1, 1)"
        )
        .run(WORKTREE_ID, sessionId)
    }
    return state
  }
  ensureSession(HOME_CHAT_ID)

  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: []
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
    updateFolderWorkspace: (id, patch) => {
      folderRecord = id === FOLDER_ID ? { ...folderRecord, ...patch } : folderRecord
    }
  }

  const replyJournal: ConnectorReplyJournal = {
    read: async (id) =>
      readJournalConnectorReplies(journalDb).filter((r) => id === undefined || r.sessionId === id),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(journalDb, account, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(journalDb, fills, nowMs) > 0,
    enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(journalDb, row),
    sent: async (keys) => sentJournalConnectorReplies(journalDb, keys, nowMs)
  }
  const waitOwed = (account: string, prose: string) =>
    vi.waitFor(async () =>
      expect(
        (await replyJournal.readOwed(account, null, 20)).some((r) => r.fill?.prose === prose)
      ).toBe(true)
    )

  const completionListeners = new Set<CompletionListener>()
  const admit = (sessionId: string, clientMessageId: string, body: AgentJournalMessageItem) => {
    const state = ensureSession(sessionId)
    const epoch = { sessionId, epoch: 'e1' } as const
    journalDb.exec('BEGIN IMMEDIATE')
    applyJournalDomainSubmission(
      journalDb,
      dir,
      epoch,
      {
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' }
        }
      },
      {
        identity: {
          sessionId,
          workspaceId: WORKTREE_ID,
          hostId: LOCAL_EXECUTION_HOST_ID,
          agent: bot.agent,
          providerHandle: null
        }
      },
      nowMs
    )
    journalDb.exec('COMMIT')
    const item = readJournalDomainDispatchItem(
      journalDb,
      epoch,
      agentJournalSubmissionKey(clientMessageId)
    )!.item
    state.items.push(item)
    state.seq = Math.max(state.seq, item.sequence)
    state.lastMessageId = clientMessageId
    const submission: AgentJournalSubmission = {
      clientMessageId,
      payloadFingerprint: clientMessageId,
      fence: 1,
      dispatchState: 'accepted',
      providerItemId: null,
      reason: null,
      submittedAt: nowMs,
      resolvedAt: nowMs
    }
    state.submissions.push(submission)
    return { item, submission }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real-seam test chat host implementing methods exercised by deliverToChat & ChatTurns.
  const chat = {
    deps: {
      store: { getConversation: (id: string) => (sessions.has(id) ? { currentFence: 1 } : null) }
    },
    send: async (
      _c: unknown,
      req: {
        envelope: { sessionId: string; clientOperationId: string }
        body: AgentJournalMessageItem
      }
    ) => {
      const { sessionId, clientOperationId } = req.envelope
      return {
        ok: true as const,
        value: { sessionId, submission: admit(sessionId, clientOperationId, req.body).submission }
      }
    },
    subscribeTurnCompletions: (listener: CompletionListener) => {
      completionListeners.add(listener)
      return () => completionListeners.delete(listener)
    },
    journalReads: async (sessionId: string) => {
      const state = ensureSession(sessionId)
      return {
        operationWindow: async () => ({
          snapshot: {
            sessionId,
            cursor: { epoch: 'e1', sequence: state.seq },
            items: [...state.items],
            submissions: [...state.submissions]
          },
          complete: true
        }),
        canonicalItemIds: async (ids: readonly string[]) =>
          ids.map((itemId) => ({ itemId, canonicalItemId: itemId }))
      }
    },
    publishedWork: () => ({ working: false, actionablePrompts: [], activeTurnOpener: null }),
    currentWork: async () => ({ working: () => false, hasActionablePrompt: () => false }),
    conversation: async (sessionId: string) => {
      const state = ensureSession(sessionId)
      return {
        journal: {
          items: [...state.items],
          submissions: [...state.submissions],
          queuedMessages: { returned: async () => [] }
        }
      }
    },
    respondToPrompt: async () => ({ ok: true as const }),
    cancel: async () => ({ ok: true as const })
  } as unknown as ConversationChat

  const bots = botConversations({
    bots: { enabled: () => true, list: () => [bot] },
    ensureChat: async () => HOME_CHAT_ID,
    startSession: async () => {
      const id = testOrcaSessionId(String(nextChatSeq++).padStart(8, '0'))
      ensureSession(id)
      return id
    },
    botWork: { pullRequests: async () => [] },
    launchOptions: () => ({})
  })
  const host: ExternalConversationHost = {
    bots,
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
  }
  const localTurnReplies = new LocalTurnReplyQueue({
    journal: () => replyJournal,
    onSaved: onFilled
  })
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => orchDb),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {},
    replyFill: () => conversationReplyFill(() => replyJournal, onFilled),
    enqueueLocalTurnReply: (event) => localTurnReplies.enqueue(event)
  })

  const completeTurn = (sessionId: string, openerItemId: string, assistantText: string) => {
    const state = ensureSession(sessionId)
    nowMs += 1_000
    const turnItemId = `turn-item-${nextTurnSeq++}`
    const turnId = `prov-${turnItemId}`
    state.items.push(
      {
        itemId: `said-${turnItemId}`,
        revision: 1,
        sequence: ++state.seq,
        observedAt: nowMs,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: assistantText }]
        },
        turnScope: { kind: 'turn', turnItemId }
      },
      {
        itemId: turnItemId,
        revision: 1,
        sequence: ++state.seq,
        observedAt: nowMs,
        body: {
          kind: 'turn',
          turnId,
          state: 'completed',
          outcome: 'success',
          startedAt: nowMs - 500,
          userItemId: openerItemId
        }
      }
    )
    const completion = {
      sessionId,
      turnId,
      scope: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: WORKTREE_ID,
        workspaceKind: 'folder'
      } as const,
      outcome: 'success' as const,
      completedAt: nowMs,
      journalCursor: { epoch: 'e1', sequence: state.seq }
    }
    completionListeners.forEach((l) => l.emit({ type: 'completion', completion }))
  }

  const finishLatestInboundTurn = (id: string, text: string) =>
    completeTurn(id, agentJournalSubmissionKey(ensureSession(id).lastMessageId!), text)

  const runWorkerReportTurn = (sessionId: string, reportText: string) => {
    if (!isOrcaSessionId(sessionId)) {
      throw new Error(`Expected OrcaSessionId, got ${sessionId}`)
    }
    const workerHandle = `worker_${String(nextTurnSeq).padStart(8, '0')}`
    const run = orchDb.createRun({
      objective: 'Background check',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: sessionId
    })
    const task = orchDb.createTask({ runId: run.id, spec: 'Check build' })
    const dispatch = orchDb.createDispatchContext({
      taskId: task.id,
      assigneeHandle: workerHandle,
      creator: { kind: 'session', orcaSessionId: sessionId, turnSource: 'connector' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const msg = orchDb.insertMessage({
      runId: run.id,
      from: workerHandle,
      to: `run:${run.id}`,
      subject: 'Build finished',
      body: reportText,
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
      senderDispatchId: dispatch.id
    })
    const { body } = structuredMailMessage({
      db: orchDb,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      message: msg,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: workerHandle, agent: bot.agent }),
      followUp: undefined,
      sessionId,
      conversationPlace: (from) => chatMailPlace(store, sessionId, from)
    })
    completeTurn(
      sessionId,
      admit(sessionId, `report-mail-${nextTurnSeq}`, body).item.itemId,
      reportText
    )
  }

  const runOrcaTypedTurn = (id: string, text: string, reply: string) =>
    completeTurn(
      id,
      admit(id, `orca-typed-${nextTurnSeq}`, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text }]
      }).item.itemId,
      reply
    )
  const seedLegacyBotChatLink = (source: 'lark' | 'telegram' | 'imessage', externalId: string) => {
    ;(folderRecord.externalConversations ??= []).push({
      source,
      externalId,
      sessionId: HOME_CHAT_ID,
      paneKey: chatPaneKey(HOME_CHAT_ID),
      agent: bot.agent,
      bot: { kind: 'bot-chat', botId: bot.id },
      createdAt: BASE_NOW - 10_000
    })
  }
  return {
    dir,
    store,
    seam,
    host,
    replyJournal,
    waitOwed,
    getNow: () => nowMs,
    seedLegacyBotChatLink,
    finishLatestInboundTurn,
    runWorkerReportTurn,
    runOrcaTypedTurn,
    reopenJournal: () => (journalDb.close(), (journalDb = openJournalDb())),
    close: () => {
      localTurnReplies.dispose()
      seam.dispose('connectors_disabled')
      orchDb.close()
      journalDb.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('Local connectors: own DM chats, bot-chat migration, and worker reports', () => {
  let previousSecretStore: PropertyDescriptor | undefined
  const cleanups: (() => void | Promise<void>)[] = []

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = (): never => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
  })

  const larkApp = {
    appId: LARK_APP_ID,
    appSecret: 'sec_dm_own_01',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout'
  }
  it('Lark: migrates bot-chat DM, isolates two DM people, delivers DM & group worker reports across restart, and never posts Orca-typed turns', async () => {
    const bot = scoutBot([
      { id: 'ou_member_daniel', name: 'Daniel Cho', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    let activeService: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => activeService?.repliesFilled())
    cleanups.push(() => h.close())

    const server = new FakeLarkServer()
    server.registerApp(larkApp)
    await server.start()
    cleanups.push(() => server.close())

    const ownerExtId = larkConversationExternalId(LARK_APP_ID, 'oc_dm_maya')
    const teammateExtId = larkConversationExternalId(LARK_APP_ID, 'oc_dm_daniel')
    h.seedLegacyBotChatLink('lark', ownerExtId)

    const credStore = new LarkCredentialStore(join(h.dir, 'lark-apps.enc'))
    const statePath = join(h.dir, 'lark-state.json')
    let stateStore = new LarkStateStore(statePath)
    await credStore.saveApp({
      ...larkApp,
      region: 'lark',
      botId: bot.id,
      ownerOpenId: 'ou_owner_maya'
    })
    cleanups.push(() => activeService?.stop())
    const startService = async (store: LarkStateStore) => {
      stateStore = store
      const svc = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        replyJournal: () => h.replyJournal,
        credentialStore: credStore,
        stateStore: store,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: () => h.getNow(),
        outboxRetryBaseMs: 25
      })
      activeService = svc
      await svc.start()
      await server.waitForClient(LARK_APP_ID)
      return svc
    }
    const service = await startService(stateStore)

    const linkOf = (externalId: string) => findLink(h.store, { source: 'lark', externalId })?.link
    const pushDm = (openId: string, chatId: string, messageId: string, text: string) =>
      server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: chatId,
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text })
        }
      })
    const targetOf = (op: (typeof server.ops)[number]) =>
      op.targetId ??
      server.ops.find(
        (o) => o.kind !== 'patch' && o.kind !== 'delete' && o.messageId === op.messageId
      )?.targetId
    const countSent = (targetId: string, text: string) =>
      server.ops.filter((op) => targetOf(op) === targetId && op.content?.includes(text)).length

    // 1) Owner DM bound to legacy bot-chat + teammate DM at once -> each gets its own bot chat, not Home Chat.
    await Promise.all([
      pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_1', 'start owner worker'),
      pushDm('ou_member_daniel', 'oc_dm_daniel', 'om_daniel_1', 'teammate question')
    ])

    await vi.waitFor(() => {
      expect(linkOf(ownerExtId)?.bot?.kind).toBe('bot')
      expect(linkOf(teammateExtId)?.bot?.kind).toBe('bot')
    })
    const ownerSession = linkOf(ownerExtId)!.sessionId
    const teammateSession = linkOf(teammateExtId)!.sessionId
    expect(new Set([HOME_CHAT_ID, ownerSession, teammateSession]).size).toBe(3)

    h.finishLatestInboundTurn(ownerSession, 'Owner initial reply')
    h.finishLatestInboundTurn(teammateSession, 'Teammate initial reply')
    await vi.waitFor(() => {
      expect(countSent('oc_dm_maya', 'Owner initial reply')).toBe(1)
      expect(countSent('oc_dm_daniel', 'Teammate initial reply')).toBe(1)
    })
    expect(countSent('oc_dm_maya', 'Teammate initial reply')).toBe(0)

    // 2) Worker report after DM turn ended reaches the DM once; Orca-typed turn does NOT post.
    h.runWorkerReportTurn(ownerSession, 'Worker finished DM check')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Worker finished DM check')).toBe(1))
    h.runOrcaTypedTurn(ownerSession, 'local note in Orca', 'Private Orca answer')
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_root',
        chat_id: 'oc_grp_eng',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 kick off group worker' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(stateStore.listThreadsForApp(LARK_APP_ID)).toHaveLength(1))
    const groupExtId = larkConversationExternalId(
      LARK_APP_ID,
      stateStore.listThreadsForApp(LARK_APP_ID)[0]!.threadId
    )
    await vi.waitFor(() => expect(linkOf(groupExtId)).toBeDefined())
    const groupSession = linkOf(groupExtId)!.sessionId
    h.finishLatestInboundTurn(groupSession, 'Group worker started')
    await vi.waitFor(() => expect(countSent('om_grp_root', 'Group worker started')).toBe(1))
    h.runWorkerReportTurn(groupSession, 'Group worker report done')
    await vi.waitFor(() => expect(countSent('om_grp_root', 'Group worker report done')).toBe(1))
    expect(server.ops.some((op) => op.content?.includes('Private Orca answer'))).toBe(false)

    // 3) Restart between report turn end and delivery: send fails -> stop -> reopen state & journal -> delivers once.
    const sendSpy = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValue(new Error('offline_before_restart'))
    h.runWorkerReportTurn(ownerSession, 'Report across Lark restart')
    await h.waitOwed(`lark:${LARK_APP_ID}`, 'Report across Lark restart')
    await vi.waitFor(() =>
      expect(
        sendSpy.mock.calls.some((a) => JSON.stringify(a[0]).includes('Report across Lark restart'))
      ).toBe(true)
    )
    expect(countSent('oc_dm_maya', 'Report across Lark restart')).toBe(0)
    service.stop()
    await stateStore.flush()
    sendSpy.mockRestore()
    h.reopenJournal()
    await startService(new LarkStateStore(statePath))
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Report across Lark restart')).toBe(1))
  })

  it('Telegram: migrates bot-chat DM, isolates DM topic & teammate DM, delivers worker report across restart, and never posts Orca-typed turns', async () => {
    const bot = scoutBot([
      { id: '6002', name: 'Daniel Cho', source: 'telegram', workspaceId: TG_BOT_ID }
    ])
    let activeHost: TelegramHostService | null = null
    const h = createRealSeamHarness(bot, () => activeHost?.repliesFilled())
    cleanups.push(() => h.close())

    const fake = new FakeTelegramServer()
    await fake.start()
    cleanups.push(() => fake.close())
    fake.registerBot(TG_TOKEN, {
      id: Number(TG_BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_dm_test_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })

    const ownerDmExtId = `telegram:${TG_BOT_ID}:5001:dm`
    const ownerTopicExtId = `telegram:${TG_BOT_ID}:5001:topic:77`
    const teammateDmExtId = `telegram:${TG_BOT_ID}:6002:dm`
    h.seedLegacyBotChatLink('telegram', ownerDmExtId)

    const credStore = new TelegramCredentialStore(join(h.dir, 'tg-bots.enc'))
    const stateStore = new TelegramStateStore(join(h.dir, 'tg-state.json'))
    await credStore.saveBot({
      telegramBotId: TG_BOT_ID,
      botToken: TG_TOKEN,
      botUsername: 'scout_dm_test_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      canReadAllGroupMessages: true,
      updatedAt: '2026-12-09T00:00:00.000Z'
    })
    const startHost = async () => {
      const tg = new TelegramHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        replyJournal: () => h.replyJournal,
        credentialStore: credStore,
        stateStore,
        isEnabled: () => true,
        apiBaseUrl: fake.baseUrl,
        now: () => h.getNow()
      })
      activeHost = tg
      await tg.start()
      return tg
    }
    const tg = await startHost()
    cleanups.push(() => {
      activeHost?.stop()
      return activeHost?.poller.stopAll()
    })

    const nowSec = Math.floor(h.getNow() / 1000)
    const linkOf = (externalId: string) =>
      findLink(h.store, { source: 'telegram', externalId })?.link
    const pushDm = (
      id: number,
      userId: number,
      firstName: string,
      text: string,
      topicId?: number
    ) =>
      fake.pushUpdate(TG_TOKEN, {
        update_id: id,
        message: {
          message_id: id + 9,
          date: nowSec,
          chat: { id: userId, type: 'private' },
          from: { id: userId, is_bot: false, first_name: firstName },
          ...(topicId ? { is_topic_message: true, message_thread_id: topicId } : {}),
          text
        }
      })
    const delivered: { chatId: number; threadId: number | undefined; text: string }[] = []
    const origTgSend = TelegramBotApiClient.prototype.sendMessage
    vi.spyOn(TelegramBotApiClient.prototype, 'sendMessage').mockImplementation(async function (
      this: TelegramBotApiClient,
      p
    ) {
      const res = await origTgSend.call(this, p)
      delivered.push({ chatId: Number(p.chatId), threadId: p.messageThreadId, text: p.text })
      return res
    })
    const countSent = (chatId: number, text: string, threadId?: number) =>
      delivered.filter(
        (m) => m.chatId === chatId && m.threadId === threadId && m.text.includes(text)
      ).length

    // 1) Owner legacy bot-chat DM + owner DM topic + teammate DM.
    pushDm(1, 5001, 'Maya', 'owner dm hello')
    pushDm(2, 5001, 'Maya', 'topic worker ask', 77)
    pushDm(3, 6002, 'Daniel', 'teammate dm ask')

    await vi.waitFor(() => {
      expect(linkOf(ownerDmExtId)?.bot?.kind).toBe('bot')
      expect(linkOf(ownerTopicExtId)?.bot?.kind).toBe('bot')
      expect(linkOf(teammateDmExtId)?.bot?.kind).toBe('bot')
    })
    const ownerSession = linkOf(ownerDmExtId)!.sessionId
    const topicSession = linkOf(ownerTopicExtId)!.sessionId
    const teammateSession = linkOf(teammateDmExtId)!.sessionId
    expect(new Set([HOME_CHAT_ID, ownerSession, topicSession, teammateSession]).size).toBe(4)

    h.finishLatestInboundTurn(ownerSession, 'Owner TG reply')
    h.finishLatestInboundTurn(topicSession, 'Topic TG reply')
    h.finishLatestInboundTurn(teammateSession, 'Teammate TG reply')
    await vi.waitFor(() => {
      expect(countSent(5001, 'Owner TG reply')).toBe(1)
      expect(countSent(5001, 'Topic TG reply', 77)).toBe(1)
      expect(countSent(6002, 'Teammate TG reply')).toBe(1)
    })

    // 2) Worker report reaches DM topic once; Orca-typed turn does NOT post.
    h.runWorkerReportTurn(topicSession, 'Topic worker finished')
    await vi.waitFor(() => expect(countSent(5001, 'Topic worker finished', 77)).toBe(1))
    h.runOrcaTypedTurn(ownerSession, 'typed in Orca', 'TG private Orca note')

    // 3) Restart between report turn end and delivery: 500 -> stop -> reopen journal -> delivers once.
    const restartMsg = 'Report across Telegram restart'
    fake.injectNextError(TG_TOKEN, 'sendMessage', {
      status: 500,
      errorCode: 500,
      description: 'Internal Server Error'
    })
    h.runWorkerReportTurn(ownerSession, restartMsg)
    await h.waitOwed(`telegram:${TG_BOT_ID}`, restartMsg)
    await tg.bridge.drainReplies(TG_BOT_ID)
    expect(countSent(5001, restartMsg)).toBe(0)
    tg.stop()
    await tg.poller.stopAll()
    h.reopenJournal()
    const restartedTg = await startHost()
    await vi.waitFor(() => expect(countSent(5001, restartMsg)).toBe(1))
    await restartedTg.bridge.drainReplies(TG_BOT_ID)
    expect(countSent(5001, restartMsg)).toBe(1)
    expect(delivered.some((m) => m.text.includes('TG private Orca note'))).toBe(false)
  })

  it('iMessage: migrates bot-chat DM without dropping old reply, delivers worker report across restart, and never posts Orca-typed turns', async () => {
    const bot = scoutBot()
    const h = createRealSeamHarness(bot, () => {})
    cleanups.push(() => h.close())

    const im = imessageFixture()
    disconnectIMessage(im.reader.state, im.reader.connection, im.reader.target)
    const setup = { ...im.reader.target, botId: bot.id, address: 'self@example.test' }
    let imNow = imessageStart
    const sentTexts: string[] = []
    let failSend = false
    let refusedRestartReport = false
    const makeCommands = () =>
      workerCommands(
        im.reader.state,
        im.reader.path,
        async (_target, text) => {
          if (failSend) {
            refusedRestartReport ||= text.includes('Report across iMessage restart')
            return 'not-ready'
          }
          sentTexts.push(text)
          im.add(text, 1, imNow)
          im.add(text, 0, imNow + 50)
          return undefined
        },
        () => imNow
      )
    let call = makeCommands()
    const { binding } = await call({ kind: 'open', setup })
    const externalId = `imessage:${binding!.generation}`
    h.seedLegacyBotChatLink('imessage', externalId)
    await h.replyJournal.enqueueFilled!({
      account: externalId,
      deliveryId: 'report:legacy-home',
      conversation: { source: 'imessage', externalId },
      sessionId: HOME_CHAT_ID,
      prose: 'Pending Home Chat reply',
      filledAt: imNow
    })
    const makeBridge = () =>
      createIMessageBridge(binding!, {
        bot: () => bot,
        host: () => h.host,
        seam: h.seam,
        journal: () => h.replyJournal,
        call: (cmd) => call(cmd),
        now: () => imNow
      })
    let bridge = makeBridge()
    cleanups.push(() => bridge.stop())
    // 1) Owner sends iMessage on legacy bot-chat link -> moves to own bot chat and drains both Home Chat & new replies once.
    im.add('check tests', 1, imNow)
    im.add('check tests', 0, imNow + 50)
    await bridge.poll()
    const migrated = findLink(h.store, { source: 'imessage', externalId })!.link
    expect(migrated.bot?.kind).toBe('bot')
    expect(migrated.sessionId).not.toBe(HOME_CHAT_ID)
    imNow += 3_000
    h.finishLatestInboundTurn(migrated.sessionId, 'Tests started')
    const expected = ['[Scout] Pending Home Chat reply', '[Scout] Tests started']
    await vi.waitFor(async () => {
      await bridge.poll()
      expect(sentTexts).toEqual(expected)
    })
    // 2) Worker report after DM turn ended reaches iMessage once; Orca-typed turn does NOT post.
    imNow += 3_000
    h.runWorkerReportTurn(migrated.sessionId, 'Worker report green')
    expected.push('[Scout] Worker report green')
    await vi.waitFor(() => expect(sentTexts).toEqual(expected))
    imNow += 3_000
    h.runOrcaTypedTurn(migrated.sessionId, 'local Orca question', 'Private iMessage Orca note')
    // 3) Restart between turn end and delivery: send fails -> stop & reopen -> delivers once after restart.
    failSend = true
    imNow += 3_000
    h.runWorkerReportTurn(migrated.sessionId, 'Report across iMessage restart')
    await vi.waitFor(() => expect(refusedRestartReport).toBe(true))
    await h.waitOwed(externalId, 'Report across iMessage restart')
    expect(sentTexts).toEqual(expected)
    bridge.stop()
    h.reopenJournal()
    im.restart()
    failSend = false
    call = makeCommands()
    await call({ kind: 'open' })
    bridge = makeBridge()
    imNow += 3_000
    await bridge.poll()
    expect(sentTexts).toEqual([...expected, '[Scout] Report across iMessage restart'])
  })
})
