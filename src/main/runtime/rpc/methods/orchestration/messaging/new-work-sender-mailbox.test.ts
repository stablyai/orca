import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { codexTurnLifecycleIdentity } from '../../../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { JournalSqlScope } from '../../../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { migrateJournalDomainSchema } from '../../../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainDispatch } from '../../../../../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../../../../../native-chat/agent-session-journal/items/journal-domain-item'
import { applyJournalDomainSubmission } from '../../../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import {
  readJournalDomainOperationWindow,
  type JournalOperationWindowAnchors
} from '../../../../../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import Database from '../../../../../sqlite/sync-database'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { caller, DOCS_CHAT, WORKER } from './bot-recipient.test-fixture'
import { newWorkSenderMailbox } from './new-work-sender-mailbox'

const EPOCH = 'epoch'
const target = { sessionId: WORKER, epoch: EPOCH }
const TASK: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Build the slot picker' }]
}
const NEW_WORK_MAIL: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'You have 1 orchestration message' }],
  from: {
    kind: 'agent',
    senders: [],
    orchestration: {
      message: 'mail-notice',
      mailbox: `orca_session_id:${WORKER}`,
      dispatchId: null,
      messages: [{ messageId: 'msg_1', runId: 'run_1', from: `orca_session_id:${DOCS_CHAT}` }]
    }
  }
}

/** The worker's saved journal: its finished task turn, then the running turn the new mail opened. */
function workerJournal(): Database {
  const db = new Database(':memory:')
  onTestFinished(() => db.close())
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES(?,'workspace',?,0,1)`).run(WORKER, EPOCH)
  const identity = {
    sessionId: WORKER,
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: codexProviderHandle('thread')
  }
  let now = 1
  const turns = [
    { id: 'task', body: TASK, end: { state: 'completed', outcome: 'success' } },
    { id: 'new-work', body: NEW_WORK_MAIL, end: { state: 'running' } }
  ] as const
  db.exec('BEGIN IMMEDIATE')
  for (const [ordinal, { id, body, end }] of turns.entries()) {
    const turn = codexTurnLifecycleIdentity(WORKER, id)
    applyJournalDomainSubmission(
      db,
      '',
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint(WORKER, body),
          fence: 1,
          origin: 'client',
          source: { kind: 'agent' },
          handoverRecorded: true
        }
      },
      { identity },
      now++
    )
    // The handover moves the prompt past its submission, which an indexed-only read can't follow.
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: id, fence: 1, state: 'pending', turnScope: { kind: 'thread' } }
      },
      now++
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: id,
          fence: 1,
          state: 'accepted',
          providerIdentity: { provider: 'codex', threadId: 'thread', turnId: 'echo', ordinal },
          answeredInTurn: { turn, via: 'start' }
        }
      },
      now++
    )
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: turn,
        body: { kind: 'turn', turnId: id, userItemId: agentJournalSubmissionKey(id), ...end },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  }
  db.exec('COMMIT')
  return db
}

/** The native-chat host over that journal, serving the worker and the chat that sent the mail. */
function serveChats(journal: Database): void {
  const records = new Map([WORKER, DOCS_CHAT].map((id) => [id, botChat('Chat', id).record]))
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()]
      }
    },
    reads: { agentRunning: () => true },
    journalReads: async (sessionId: string) => ({
      operationWindow: async (anchors: JournalOperationWindowAnchors) =>
        readJournalDomainOperationWindow(new JournalSqlScope(journal, sessionId, EPOCH), anchors)
    }),
    conversation: async () => ({
      journal: { queuedMessages: { failureHolds: async () => false } }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the record store, agent state, journal reads and queue hold are read here.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  onTestFinished(() => setStructuredAgentSessionHost(null))
}

// #89988: the question went to the worker's old Run, which no one reads, and was lost.
it('sends the question of a worker with an earlier turn to the chat that gave it new work', async () => {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime } = harness.setup(false)
  onTestFinished(() => {
    harness.cleanup()
    vi.restoreAllMocks()
  })
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  serveChats(workerJournal())
  const run = db.runs.createRun({
    objective: 'Old work',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const { sessionId, orcaSessionId } = caller(WORKER)

  await expect(
    newWorkSenderMailbox(runtime, db, { sessionId, orcaSessionId, runId: run.id })
  ).resolves.toBe('orca_session_id:22222222-2222-4222-8222-222222222222')
})
