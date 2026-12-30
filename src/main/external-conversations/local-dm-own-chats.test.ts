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
import { botConversations } from '../bots/chats/bot-conversations'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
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
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import {
  chatMailPlace,
  findLink,
  findLinkForSession,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import { forgetEarlierChat } from './external-conversation-link-writes'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { deliverLocalMessage } from './local-connector-admission'
import * as sessionLineage from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import * as disconnectReplies from '../local-connectors/disconnect-replies'
import { ExternalConversationSeam } from './external-conversation-seam'
import { quietSeamDeps } from './external-conversation-seam-deps.test-fixture'
import { LocalTurnReplyQueue } from './local-turn-reply-queue'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../telegram/telegram-host-service'

vi.mock('../imessage/imessage-switch', () => ({ requireIMessageHost: () => {} }))

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const BASE_NOW = 1_700_000_000_000
const FOLDER_ID = 'folder-scout'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const HOME_CHAT_ID = testOrcaSessionId('00000000')
const LARK_APP_ID = 'cli_a1b2c3d4e5f69901'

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
  // What holds a chat, and what each link save and message admission did, in order.
  const holds = new Map<string, 'turn' | 'question'>()
  const steps: string[] = []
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
      steps.push(`admit:${sessionId}`)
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
    currentWork: async (id: string) => ({
      working: () => holds.get(id) === 'turn',
      hasActionablePrompt: () => false
    }),
    readStatusSummary: (id: string) =>
      holds.get(id) === 'question'
        ? { awaitsQuestion: { itemId: 'q1', text: 'Which one?' } }
        : undefined,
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
    mutations: {
      respondToPrompt: async () => ({ ok: true as const }),
      cancel: async () => ({ ok: true as const })
    }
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
  const openSeam = () =>
    new ExternalConversationSeam(
      quietSeamDeps({
        store,
        flush: async () => {
          steps.push(`saved:${folderRecord.externalConversations?.map((l) => l.sessionId).join()}`)
        },
        receipts: new DeliveryReceipts(() => orchDb),
        replyFill: () => conversationReplyFill(() => replyJournal, onFilled),
        repliesFilled: onFilled,
        enqueueLocalTurnReply: (event) => localTurnReplies.enqueue(event)
      })
    )
  const seam = openSeam()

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
    const run = orchDb.runs.createRun({
      objective: 'Background check',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: sessionId
    })
    const task = orchDb.tasks.createTask({ runId: run.id, spec: 'Check build' })
    const dispatch = orchDb.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: workerHandle,
      creator: { kind: 'session', orcaSessionId: sessionId, turnSource: 'connector' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const msg = orchDb.messages.insertMessage({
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
    openSeam,
    holds,
    steps,
    textsIn: (id: string) =>
      ensureSession(id).items.flatMap(({ body }) =>
        body.kind === 'message' && body.role === 'user'
          ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
          : []
      ),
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
    vi.spyOn(disconnectReplies, 'localReplyJournal').mockReturnValue(h.replyJournal)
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

    // `!new` while the chat works is answered at once and leaves no Working card behind.
    await pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_2', 'a long task')
    await vi.waitFor(() => expect(stateStore.listPendingStatusCards(LARK_APP_ID)).toHaveLength(1))
    h.holds.set(ownerSession, 'turn')
    await pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_3', '!new')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Send !new again')).toBe(1))
    h.holds.clear()
    h.finishLatestInboundTurn(ownerSession, 'Long task done')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Long task done')).toBe(1))
    await vi.waitFor(() => expect(stateStore.listPendingStatusCards(LARK_APP_ID)).toEqual([]))
    // Idle, it leaves one small grey line and no status card.
    const before = server.ops.length
    await pushDm('ou_member_daniel', 'oc_dm_daniel', 'om_daniel_2', '!new')
    await vi.waitFor(() => expect(countSent('oc_dm_daniel', 'New chat started.</font>')).toBe(1))
    expect(
      server.ops.slice(before).filter((op) => targetOf(op) === 'oc_dm_daniel' && op.content)
    ).toHaveLength(1)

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

  describe('`!new`', () => {
    const DM = 'telegram:77:501:dm'
    const ownerSays = (text: string) => ({
      userId: '501',
      role: 'owner' as const,
      place: { kind: 'direct_message' as const, id: '501' },
      text,
      context: []
    })
    const setup = (bot = scoutBot()) => {
      const h = createRealSeamHarness(bot, () => {})
      cleanups.push(() => h.close())
      vi.spyOn(disconnectReplies, 'localReplyJournal').mockReturnValue(h.replyJournal)
      vi.spyOn(sessionLineage, 'readAgentSessionRecordStore').mockReturnValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what tells an empty chat.
        {
          getRecord: (id: string) =>
            h.textsIn(id).length > 0 ? null : { providerHandleChain: [] },
          listRecords: () => []
        } as unknown as ReturnType<typeof sessionLineage.readAgentSessionRecordStore>
      )
      const say = (
        id: string,
        text: string,
        {
          externalId = DM,
          images,
          seam = h.seam
        }: Partial<{
          externalId: string
          images: string[]
          seam: ExternalConversationSeam
        }> = {}
      ) =>
        deliverLocalMessage(seam, h.host, { source: 'telegram', externalId }, id, {
          agent: bot.agent,
          target: { kind: 'bot', botId: bot.id },
          prompt: text,
          asker: ownerSays(text),
          reply: { account: 'telegram:77' },
          ...(images ? { images } : {})
        })
      const linkOf = (externalId = DM) =>
        findLink(h.store, { source: 'telegram', externalId })!.link
      const said = async () =>
        (await h.replyJournal.readOwed('telegram:77', null, 50)).map((row) => row.fill?.prose)
      return { h, say, linkOf, said }
    }

    it('gives the direct message a new chat, and what the old one owes still reaches it', async () => {
      const { h, say, linkOf, said } = setup()
      const unwatch = h.seam.watch({ ...h.host, localBridge: true }, () => {})
      await say('m1', 'my code word is walnut')
      await say('t1', 'teammate asks', { externalId: 'telegram:77:502:dm' })
      const old = linkOf().sessionId
      const teammate = linkOf('telegram:77:502:dm').sessionId
      h.finishLatestInboundTurn(old, 'Noted')
      h.steps.length = 0
      expect(await say('m2', ' !NEW ')).toEqual({ outcome: 'accepted', answered: true })
      expect((await said()).at(-1)).toBe('New chat started.')
      const next = linkOf().sessionId
      expect(next).not.toBe(old)
      // Saved before the new chat hears anything: a restart between never leads back to the old one.
      expect(h.steps[0]).toMatch(/^saved:/)
      expect(h.steps[0]).toContain(next)
      expect(h.steps[0]).not.toContain(old)
      // Nobody has written in it, so it stays the one, whatever the old chat asks meanwhile.
      h.holds.set(old, 'question')
      await say('m2b', '!new')
      h.holds.clear()
      expect(linkOf().sessionId).toBe(next)
      expect(h.steps.join()).not.toContain('admit')
      const key = { source: 'telegram' as const, externalId: DM }
      expect(
        (await h.seam.send(h.host, key, 'r1', { text: 'Continue', resume: true })).outcome
      ).toBe('refused')
      await say('m3', 'fix the login')
      expect(h.textsIn(next).join()).toContain('fix the login')
      expect(h.textsIn(old).join()).not.toContain('fix the login')
      expect(linkOf('telegram:77:502:dm').sessionId).toBe(teammate)

      h.runWorkerReportTurn(old, 'The old worker is done')
      await h.waitOwed('telegram:77', 'The old worker is done')
      unwatch()
      h.runWorkerReportTurn(old, 'Done while nothing watched')
      await h.waitOwed('telegram:77', 'Done while nothing watched')
      h.runOrcaTypedTurn(old, 'a note typed in Orca', 'Only for Orca')
      await say('m4', '!new')
      expect(linkOf().earlierChats).toEqual([old, next])
      expect(findLinkForSession(h.store, old)?.link.externalId).toBe(DM)
      const owed = await h.replyJournal.readOwed('telegram:77', null, 50)
      expect(owed.some((row) => row.fill?.prose === 'Only for Orca')).toBe(false)
      const current = linkOf().sessionId
      forgetEarlierChat(h.store, old)
      expect(linkOf()).toMatchObject({ sessionId: current, earlierChats: [next] })
    })

    it('switches nothing while the chat works or waits for an answer, and says so', async () => {
      const { h, say, linkOf, said } = setup()
      await say('m1', 'long job')
      const old = linkOf().sessionId
      const heard = h.textsIn(old).length
      for (const [id, why] of [
        ['m2', 'turn'],
        ['m3', 'question']
      ] as const) {
        h.holds.set(old, why)
        expect(await say(id, '!new')).toEqual({ outcome: 'accepted', answered: true })
      }
      // Typed as the answer to that question, it is stored nowhere and the question stays open.
      const asker = ownerSays('!new')
      expect(
        await h.seam.answer(
          h.host,
          { source: 'telegram', externalId: DM },
          'q1',
          { text: '!new' },
          {
            deliveryId: 'm4',
            asker,
            reply: { account: 'telegram:77' }
          }
        )
      ).toEqual({ outcome: 'refused', reason: 'prompt_unsupported' })
      expect(linkOf().sessionId).toBe(old)
      expect(h.textsIn(old)).toHaveLength(heard)
      const lines = (await said()).filter((prose) => prose?.includes('Send !new again'))
      expect(lines).toHaveLength(3)
    })

    it('starts one new chat for a delivery that comes twice, a restart in between included', async () => {
      const { h, say, linkOf } = setup()
      await say('m1', 'hello')
      await Promise.all([say('m2', '!new'), say('m2', '!new')])
      const next = linkOf().sessionId
      await say('m2', '!new')
      expect(linkOf().sessionId).toBe(next)
      expect(linkOf().earlierChats).toHaveLength(1)

      await say('m2b', 'and now')
      await say('m3', '!new')
      const saved = linkOf().sessionId
      expect(saved).not.toBe(next)
      const restarted = h.openSeam()
      cleanups.push(() => restarted.dispose('connectors_disabled'))
      await say('m3', '!new', { seam: restarted })
      expect(await say('m3b', '!new', { seam: restarted })).toMatchObject({ answered: true })
      expect(linkOf().sessionId).toBe(saved)
      await say('m4', 'go on', { seam: restarted })
      expect(h.textsIn(saved).join()).toContain('go on')
    })

    it('tells the cloud of the chat it opened, under its account and Slack place', async () => {
      const { h } = setup()
      const host = { ...h.host, account: 'acct-1' }
      const key = { source: 'slack' as const, externalId: 'opaque-dm' }
      const heard: unknown[] = []
      h.seam.watch(host, (event) => heard.push(event))
      const { initial } = await h.seam.start(host, key, 'm1', {
        agent: 'codex',
        target: { kind: 'bot', botId: 'bot-scout' },
        prompt: '!new',
        asker: { ...ownerSays('!new'), messageRef: 'slack:T1:D1:D1:1700000000.000100' },
        reply: { account: 'acct-1' }
      })
      expect(initial).toEqual({ outcome: 'accepted', answered: true })
      expect(h.steps.join()).not.toContain('admit')
      expect(findLink(h.store, key)?.link).toMatchObject({
        account: 'acct-1',
        slackPlace: { teamId: 'T1', channelId: 'D1', threadTs: null }
      })
      expect(heard).toContainEqual(expect.objectContaining({ kind: 'linked' }))
    })

    it('leaves the Home Chat behind, and is an ordinary message anywhere else', async () => {
      const { h, say, linkOf } = setup()
      h.seedLegacyBotChatLink('telegram', DM)
      h.runOrcaTypedTurn(
        findLink(h.store, { source: 'telegram', externalId: DM })!.link.sessionId,
        'hi',
        'Hi!'
      )
      await say('m1', '/new')
      expect(linkOf().bot?.kind).toBe('bot')
      expect(linkOf().earlierChats).toBeUndefined()
      const chat = linkOf().sessionId
      const topic = 'telegram:77:501:topic:9'
      await say('p1', 'topic talk', { externalId: topic })
      const topicChat = linkOf(topic).sessionId
      await say('p2', '!new', { externalId: topic })
      await say('m2', '!new please look')
      await say('m3', '/clear')
      await say('m4', '!new', { images: ['/tmp/shot.png'] })
      expect(linkOf(topic).sessionId).toBe(topicChat)
      expect(linkOf().sessionId).toBe(chat)
      expect(h.textsIn(chat).join()).toContain('!new please look')
    })
  })
})
