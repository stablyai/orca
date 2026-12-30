import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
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
import { readJournalDomainDispatchItem } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch-placement'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import type { ConnectorReplyCutJournal } from '../connector-cloud/connector-reply-outbox'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import '../runtime/orchestration/db/dispatch-row-writer'
import { structuredMailMessage } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import Database from '../sqlite/sync-database'
import { chatPaneKey } from './external-conversation-chat'
import { chatMailPlace, type ExternalConversationLinkStore } from './external-conversation-links'

export const SESSION_ID = testOrcaSessionId('00000001')
export const PANE_KEY = chatPaneKey(SESSION_ID)
export const FOLDER_ID = 'example-workspace'
export const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
export const THREAD = {
  source: 'slack' as const,
  externalId: 'T00000000:C00000000:1700000000.000100:U00000000'
}
export const OTHER_THREAD = {
  source: 'slack' as const,
  externalId: 'T00000000:C00000000:1700000000.000200:U00000000'
}
export const NOW = 1_700_000_100_000
export const RESETS_AT = NOW + 3_600_000
export const REPLY_TEXT = 'PR #123 is ready for review. All checks passed on head `abc1234`.'
export const RESTART_ACTIVITY = { state: 'working' as const, prompts: [], tasks: [] }

export const LINK: ExternalConversationLink = {
  ...THREAD,
  sessionId: SESSION_ID,
  agent: 'antigravity',
  paneKey: PANE_KEY,
  bot: { kind: 'bot', botId: 'agent-example' },
  place: '#example-channel',
  createdAt: NOW - 10_000
}

export function assistantMessageItem(
  turnItemId: string,
  at: number,
  text: string
): Omit<AgentJournalRenderItem, 'revision' | 'sequence'> {
  return {
    itemId: `said-${turnItemId}`,
    observedAt: at,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
    turnScope: { kind: 'turn', turnItemId }
  }
}

export function accountFailureStatusItem(
  turnItemId: string,
  at: number,
  signedOut = false
): Omit<AgentJournalRenderItem, 'revision' | 'sequence'> {
  return {
    itemId: `limit-${turnItemId}`,
    observedAt: at,
    body: {
      kind: 'status',
      ...agentSessionFailureWords(
        signedOut
          ? agentSessionFailureFact('notSignedIn')
          : agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESETS_AT } }),
        { surface: 'row' }
      )
    }
  }
}

export function turnRecordItem(input: {
  turnItemId: string
  turnId: string
  openerItemId: string
  at: number
  state: 'completed' | 'interrupted'
  outcome?: AgentJournalTurnOutcome
}): Omit<AgentJournalRenderItem, 'revision' | 'sequence'> {
  return {
    itemId: input.turnItemId,
    observedAt: input.at,
    body: {
      kind: 'turn',
      turnId: input.turnId,
      state: input.state,
      ...(input.outcome ? { outcome: input.outcome } : {}),
      startedAt: input.at - 100,
      userItemId: input.openerItemId
    }
  }
}

export function openReportContinuationStore() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-report-continue-'))
  const journalDb = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(journalDb)
  ensureAgentSessionAttachmentClaimTables(journalDb)
  journalDb
    .prepare(
      `INSERT OR IGNORE INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
       VALUES(?, ?, 'e1', 10, 1)`
    )
    .run(WORKTREE_ID, SESSION_ID)

  const orchDb = new OrchestrationDb(':memory:')
  const target = { sessionId: SESSION_ID, epoch: 'e1' }
  const identity = {
    sessionId: SESSION_ID,
    workspaceId: WORKTREE_ID,
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'antigravity' as const,
    providerHandle: null
  }
  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: [{ ...LINK }]
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
    updateFolderWorkspace: (id, patch) => {
      if (id === FOLDER_ID) {
        folderRecord = { ...folderRecord, ...patch }
      }
    }
  }
  const replyJournal: ConnectorReplyCutJournal = {
    read: async (id) =>
      readJournalConnectorReplies(journalDb).filter((r) => id === undefined || r.sessionId === id),
    readOwed: async (acct, after, limit) =>
      readOwedJournalConnectorReplies(journalDb, acct, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(journalDb, fills, NOW) > 0,
    sent: async (keys) => sentJournalConnectorReplies(journalDb, keys, NOW),
    cut: async (rows) => cutJournalConnectorReplies(journalDb, rows) > 0,
    recut: async (claim, cut, failure) =>
      recutJournalConnectorReplies(journalDb, claim, cut, failure) > 0,
    releaseClaim: async (claim) => releaseJournalConnectorClaim(journalDb, claim) > 0,
    holdForRetry: async (rows) => holdJournalConnectorRepliesForRetry(journalDb, rows) > 0
  }

  function admitToJournal(
    messageId: string,
    body: AgentJournalMessageItem,
    answeredInTurn?: { turnItemId: string; via: 'start' | 'steer' }
  ): { item: AgentJournalRenderItem; submission: AgentJournalSubmission } {
    journalDb.exec('BEGIN IMMEDIATE')
    try {
      applyJournalDomainSubmission(
        journalDb,
        dir,
        target,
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
        { identity },
        NOW
      )
      journalDb.exec('COMMIT')
    } catch (error) {
      journalDb.exec('ROLLBACK')
      throw error
    }
    const item = readJournalDomainDispatchItem(
      journalDb,
      target,
      agentJournalSubmissionKey(messageId)
    )!.item
    return {
      item,
      submission: {
        clientMessageId: messageId,
        payloadFingerprint: messageId,
        fence: 1,
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null,
        submittedAt: NOW,
        resolvedAt: NOW,
        ...(answeredInTurn ? { answeredInTurn } : {})
      }
    }
  }

  function buildRealWorkerDoneBody(options?: {
    turnSource?: 'connector' | null
    answerDeliveryId?: string | null
    workerHandle?: string
    subject?: string
  }): AgentJournalMessageItem {
    const workerHandle = options?.workerHandle ?? 'worker_00000001'
    const turnSource = options?.turnSource === undefined ? 'connector' : options.turnSource
    const run = orchDb.runs.createRun({
      objective: 'Finish example task',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION_ID
    })
    const task = orchDb.tasks.createTask({ runId: run.id, spec: 'Implement example change' })
    const dispatch = orchDb.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: workerHandle,
      creator: {
        kind: 'session',
        orcaSessionId: SESSION_ID,
        ...(turnSource ? { turnSource } : {}),
        ...(options?.answerDeliveryId ? { answerDeliveryId: options.answerDeliveryId } : {})
      },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const message = orchDb.messages.insertMessage({
      runId: run.id,
      from: workerHandle,
      to: `run:${run.id}`,
      subject: options?.subject ?? 'PR #123 ready for review',
      body: 'PR #123 checks passed on head abc1234.',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
      senderDispatchId: dispatch.id
    })
    return structuredMailMessage({
      db: orchDb,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      message,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: workerHandle, agent: 'antigravity' }),
      followUp: undefined,
      sessionId: SESSION_ID,
      conversationPlace: (from) => chatMailPlace(store, SESSION_ID, from)
    }).body
  }

  return {
    journalDb,
    orchDb,
    store,
    replyJournal,
    admitToJournal,
    buildRealWorkerDoneBody,
    outboxAnswers: () =>
      readJournalConnectorReplies(journalDb)
        .filter((row) => row.fill?.outcome === 'answered')
        .map((row) => ({
          deliveryId: row.deliveryId,
          outcome: row.fill?.outcome ?? null,
          prose: row.fill?.prose
        })),
    setLinks: (links: ExternalConversationLink[]) => {
      folderRecord = { ...folderRecord, externalConversations: links }
    },
    close: () => {
      orchDb.close()
      journalDb.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
