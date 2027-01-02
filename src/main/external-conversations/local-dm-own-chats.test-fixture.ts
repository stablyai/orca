import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
// A real seam, journal and link store behind a stand-in chat host, for the local chat apps' direct messages.
import type { AgentSessionWireRefusal } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botConversations } from '../bots/chats/bot-conversations'
import { makeTestBot } from '../bots/core/bot.test-fixture'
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
import { structuredMailMessage } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import Database from '../sqlite/sync-database'
import { chatRuns, type SessionState } from './local-dm-chat-runs.test-fixture'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import { chatMailPlace, type ExternalConversationLinkStore } from './external-conversation-links'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { ExternalConversationSeam } from './external-conversation-seam'
import { quietSeamDeps } from './external-conversation-seam-deps.test-fixture'
import { LocalTurnReplyQueue } from './local-turn-reply-queue'

const BASE_NOW = 1_700_000_000_000
const FOLDER_ID = 'folder-scout'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
export const HOME_CHAT_ID = testOrcaSessionId('00000000')
export const LARK_APP_ID = 'cli_a1b2c3d4e5f69901'

export const scoutBot = (members: Bot['members'] = []) =>
  makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: FOLDER_ID, members })

type CompletionListener = Parameters<ConversationChat['subscribeTurnCompletions']>[0]

export function createRealSeamHarness(bot: Bot, onFilled: () => void) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-local-dm-'))
  const journalPath = join(dir, 'journal.db')
  const openJournalDb = () => {
    const db = new Database(journalPath)
    // As the app opens it: else each write waits for the disk, and a busy one outlasts `vi.waitFor`.
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    migrateJournalDomainSchema(db)
    ensureAgentSessionAttachmentClaimTables(db)
    return db
  }
  let journalDb = openJournalDb()
  const orchDb = new OrchestrationDb(':memory:')
  let nowMs = BASE_NOW
  let nextChatSeq = 1
  let nextTurnSeq = 1
  // Why the host refuses a chat's `/clear`, the chats it cleared, and what each save and admission did, in order.
  const holds = new Map<string, 'turnActive' | 'promptPending' | 'backgroundTasksRunning'>()
  const clears: string[] = []
  const lastClear = new Map<string, { operationId: string }>()
  const steps: string[] = []
  const sent: { sessionId: string; command: unknown; delivery?: string }[] = []
  const refusals: AgentSessionWireRefusal[] = []
  // Messages a chat holds in line, by the id they were sent with.
  const cards = new Map<string, { state: 'waiting'; holdReason: string | null }>()
  let loaded = true
  const can = { compact: true, compactInstructions: true }
  let onAdmit: (sessionId: string) => Promise<void> = async () => {}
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
  const runs = chatRuns({
    stateOf: ensureSession,
    tick: () => (nowMs += 1_000),
    reply: (id, openerId, text) => completeTurn(id, openerId, text)
  })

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
    const joinsRunningTurn = runs.running.has(sessionId)
    const workspaceId = WORKTREE_ID
    seam.messageAdmitted({ sessionId, workspaceId, clientMessageId, body, joinsRunningTurn })
    return { item, submission }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real-seam test chat host implementing methods exercised by deliverToChat & ChatTurns.
  const chat = {
    deps: {
      store: {
        getConversation: (id: string) =>
          sessions.has(id)
            ? { currentFence: 1, provider: bot.agent, conversationCommand: lastClear.get(id) }
            : null
      },
      agents: { capabilities: () => can }
    },
    send: async (
      _c: unknown,
      req: {
        envelope: { sessionId: string; clientOperationId: string }
        body: AgentJournalMessageItem
        delivery?: string
        beforeRun?: () => void
      }
    ) => {
      const { sessionId, clientOperationId } = req.envelope
      sent.push({ sessionId, command: req.body.command, delivery: req.delivery })
      steps.push(`admit:${sessionId}`)
      req.beforeRun?.()
      await onAdmit(sessionId)
      if (refusals.length > 0) {
        return { ok: false as const, refusal: refusals.shift()! }
      }
      void (req.body.command && runs.starting.add(sessionId))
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
    ...runs.chat,
    currentWork: async (id: string) => ({
      working: () =>
        holds.get(id) === 'turnActive' || runs.running.has(id) || runs.starting.has(id),
      hasActionablePrompt: () => false,
      actionablePrompts: () => []
    }),
    hasChildWorkOpen: (id: string) => holds.get(id) === 'backgroundTasksRunning',
    conversationCommand: async (
      _c: unknown,
      { envelope }: { envelope: { sessionId: string; clientOperationId: string } }
    ) => {
      const operationId = envelope.clientOperationId
      if (lastClear.get(envelope.sessionId)?.operationId === operationId) {
        return { ok: true as const, value: {} }
      }
      const reason = holds.get(envelope.sessionId)
      if (reason) {
        return {
          ok: false as const,
          refusal: refuse('agent_session_operation_invalid', { reason }, 'Wait.')
        }
      }
      clears.push(envelope.sessionId)
      lastClear.set(envelope.sessionId, { operationId })
      return { ok: true as const, value: {} }
    },
    readStatusSummary: (id: string) =>
      holds.get(id) === 'promptPending'
        ? { awaitsQuestion: { itemId: 'q1', text: 'Which one?' } }
        : runs.runsCommand(id)
          ? { commandOnly: true }
          : undefined,
    conversation: async (sessionId: string) => {
      const state = ensureSession(sessionId)
      return {
        journal: {
          items: [...state.items],
          submissions: [...state.submissions],
          queuedMessages: {
            returned: async () => [],
            get: async (id: string) => {
              steps.push(`place:${id}`)
              return cards.get(id) ?? null
            },
            withdraw: async (ids: string[]) => ids.filter((id) => cards.delete(id))
          }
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
    chat: {
      current: () => (loaded ? chat : null),
      ensure: async () => chat,
      onChanged: () => () => {}
    }
  }
  const localTurnReplies = new LocalTurnReplyQueue({
    journal: () => replyJournal,
    onSaved: onFilled
  })
  const openSeam = () =>
    new ExternalConversationSeam(
      quietSeamDeps({
        store,
        unwatchedChatHost: host.chat,
        ...runs.panes,
        flush: async () => {
          const links = folderRecord.externalConversations ?? []
          const owes = links.some((l) => l.compacting) ? ' owes' : ''
          steps.push(`saved:${links.map((l) => l.sessionId).join()}${owes}`)
        },
        receipts: new DeliveryReceipts(() => orchDb),
        replyFill: () => conversationReplyFill(() => replyJournal, onFilled),
        repliesFilled: () => (steps.push('filled'), onFilled()),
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

  const typeInOrca = (id: string, text: string) =>
    admit(id, `orca-typed-${nextTurnSeq}`, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }).item.itemId
  const runOrcaTypedTurn = (id: string, text: string, reply: string) =>
    completeTurn(id, typeInOrca(id, text), reply)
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
    runLatest: runs.runLatest,
    typeInOrca,
    cards,
    published: runs.published,
    starting: runs.starting,
    deleteChat: (id: string) => {
      sessions.delete(id)
      completionListeners.forEach((l) => l.onClosed?.(id))
    },
    holds,
    clears,
    steps,
    sent,
    can,
    refusals,
    setLoaded: (next: boolean) => void (loaded = next),
    onNextAdmit: (run: typeof onAdmit) => void (onAdmit = run),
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
