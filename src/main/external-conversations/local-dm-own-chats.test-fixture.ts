import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botConversations } from '../bots/chats/bot-conversations'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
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
import { chatMailPlace, type ExternalConversationLinkStore } from './external-conversation-links'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { ExternalConversationSeam } from './external-conversation-seam'
import { LocalTurnReplyQueue } from './local-turn-reply-queue'

const BASE_NOW = 1_700_000_000_000
const FOLDER_ID = 'folder-scout'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
export const HOME_CHAT_ID = testOrcaSessionId('00000000')

type CompletionListener = Parameters<ConversationChat['subscribeTurnCompletions']>[0]

export function createRealSeamHarness(bot: Bot, onFilled: () => void) {
  const cache = join(homedir(), '.cache')
  mkdirSync(cache, { recursive: true })
  const dir = mkdtempSync(join(cache, 'orca-local-dm-'))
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
  const retired = new Set<string>()
  const busy = new Set<string>()
  const locations = new Map<string, string>()
  let admissionGate: (() => Promise<void>) | undefined
  const recordOf = (id: string) =>
    sessions.has(id)
      ? {
          sessionId: id,
          provider: bot.agent,
          currentFence: 1,
          conversationName: `Local chat ${id.slice(0, 8)}`,
          location: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            workspaceId: locations.get(id) ?? WORKTREE_ID
          }
        }
      : null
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
      store: {
        getConversation: recordOf,
        listConversations: () => [...sessions.keys()].map(recordOf),
        getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
        isSessionTabRetired: (id: string) => retired.has(id),
        latestClearedFrom: () => null
      }
    },
    send: async (
      _c: unknown,
      req: {
        envelope: { sessionId: string; clientOperationId: string }
        body: AgentJournalMessageItem
        beforeRun?: () => void
        admitting?: () => void
      }
    ) => {
      req.beforeRun?.()
      await admissionGate?.()
      try {
        req.admitting?.()
      } catch {
        return { ok: false, refusal: { code: 'invalidState', message: 'Admission changed' } }
      }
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
    publishedWork: (id: string) => ({
      working: busy.has(id),
      actionablePrompts: [],
      activeTurnOpener: busy.has(id)
        ? (sessions
            .get(id)
            ?.items.findLast((item) => item.body.kind === 'message' && item.body.role === 'user') ??
          null)
        : null
    }),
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
    ownerDmRuntime: {
      parts: {
        bots: { records: { list: () => [bot] } },
        orchestration: {
          getExistingOrchestrationDb: () => orchDb,
          getOrchestrationDb: () => orchDb
        },
        commands: {
          automations: {
            listRuns: () => [],
            show: () => {
              throw new Error('No fixture automations')
            }
          }
        }
      }
    },
    installChatHost: () => {
      const previous = getStructuredAgentSessionHost()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this harness implements the store reads needed by the owner-DM resolver.
      setStructuredAgentSessionHost(chat as unknown as StructuredAgentSessionHost)
      return () => setStructuredAgentSessionHost(previous)
    },
    addOwnerChat: (id: string, workspaceId = WORKTREE_ID) => {
      ensureSession(id)
      locations.set(id, workspaceId)
      orchDb.botConversationActsFor.recordBotConversationActsFor(id, {
        actsFor: [{ kind: 'owner' }]
      })
    },
    addMemberChat: (id: string) => {
      ensureSession(id)
      orchDb.botConversationActsFor.recordBotConversationActsFor(id, {
        actsFor: [
          {
            kind: 'person',
            source: 'orca',
            userId: 'other-person',
            workspaceId: null,
            role: 'member'
          }
        ]
      })
    },
    retire: (id: string) => retired.add(id),
    setBusy: (id: string, value: boolean) => {
      if (value) {
        busy.add(id)
      } else {
        busy.delete(id)
      }
    },
    setAdmissionGate: (gate?: () => Promise<void>) => {
      admissionGate = gate
    },
    messages: (id: string) =>
      [...(sessions.get(id)?.items ?? [])].filter(
        (item) => item.body.kind === 'message' && item.body.role === 'user'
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
