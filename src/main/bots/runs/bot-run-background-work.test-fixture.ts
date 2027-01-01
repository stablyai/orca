import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { runJournalSqlCommand } from '../../native-chat/agent-session-journal/writing/journal-sql-command-dispatch'
import { readJournalSqlPoint } from '../../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import type {
  JournalItemAppendOptions,
  JournalLateDispatchInput
} from '../../native-chat/agent-session-journal/journal-store-contracts'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { createStructuredAgentSessionHostStatusFeed } from '../../native-chat/agent-session-wire/observations/structured-agent-session-host-status-feed'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import { applyJournalDomainSubmission } from '../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

export const NOW = 1_750_000_000_000
export const CLAUDE_SESSION = 'claude-session-example-1'

export const assistantText = (uuid: string, text: string) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'text', text }] }
})

export const bgToolUse = (
  uuid: string,
  id: string,
  name: 'Agent' | 'Bash' | 'Read' | 'SendMessage',
  input: Record<string, unknown>
) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }
})

export const taskStarted = (
  taskId: string,
  toolUseId: string,
  taskType: 'local_agent' | 'local_bash'
) => ({
  type: 'system',
  subtype: 'task_started',
  task_id: taskId,
  tool_use_id: toolUseId,
  task_type: taskType,
  is_backgrounded: true,
  description: taskId,
  uuid: `ts-${taskId}`
})

export const taskNotif = (uuid: string, taskId: string, toolUseId: string, summary = 'Done') => ({
  type: 'system',
  subtype: 'task_notification',
  task_id: taskId,
  tool_use_id: toolUseId,
  status: 'completed',
  summary,
  uuid
})

export const successResult = (uuid: string) => ({
  type: 'result',
  subtype: 'success',
  uuid,
  result: ''
})

export function makeDeliveryDeps(notify: BotRunDeliveryDependencies['notify'] = () => {}) {
  const posted: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements every delivery method called for channel posts
  const deps = {
    sendToChat: async (_bot: unknown, _home: unknown, text: string) => {
      posted.push(text)
    },
    noteToChat: async () => {},
    homeOf: () => 'owner',
    postAsBot: async (_bot: unknown, body: { text: string }) => {
      posted.push(body.text)
      return { ok: true as const, value: {} }
    },
    cloudSignedOut: () => false,
    noteToRun: async () => {},
    replyInThread: async () => ({ ok: true as const, value: {} }),
    turnForOf: async () => 'owner' as const,
    notify
  } as unknown as BotRunDeliveryDependencies
  const deliver = (ended: BotRunResult['ended']) =>
    deliverBotRunResult(deps, {
      automation: { id: 'auto-1', name: 'Weekly check', dtstart: NOW },
      run: { id: 'run-1', trigger: 'scheduled', createdAt: NOW },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only id, name, agent, folderWorkspaceId, and notifications on bot
      bot: {
        id: 'bot-1',
        name: 'Helper',
        agent: 'claude',
        folderWorkspaceId: 'folder-1',
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }
      } as BotRunResult['bot'],
      target: { runsIn: 'new', resultsTo: { channel: 'C0EXAMPLE' }, letBotReact: false },
      sessionId: 'chat-example-1',
      ended
    })
  return { posted, deliver }
}

function inJournalTransaction<T>(db: Database.Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}

function promptAdmission({
  db,
  dir,
  target,
  identity,
  tick
}: {
  db: Database.Database
  dir: string
  target: Parameters<typeof applyJournalDomainSubmission>[2]
  identity: Parameters<typeof applyJournalDomainSubmission>[4]['identity']
  tick: () => number
}) {
  const dispatch = (
    input: Extract<Parameters<typeof applyJournalDomainDispatch>[2], { kind: 'dispatch' }>['input']
  ) =>
    inJournalTransaction(db, () =>
      applyJournalDomainDispatch(db, target, { kind: 'dispatch', input }, tick())
    )
  /** Accepted by the host, not handed to the provider yet. */
  const queuePrompt = (
    clientMessageId: string,
    text: string,
    from?: AgentJournalMessageItem['from']
  ) => {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }],
      ...(from ? { from } : {})
    }
    const fingerprint = agentSessionSendBodyFingerprint(target.sessionId, body)
    inJournalTransaction(db, () =>
      applyJournalDomainSubmission(
        db,
        dir,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId,
            body,
            payloadFingerprint: fingerprint,
            fence: 1,
            origin: 'client',
            source: { kind: 'user' },
            handoverRecorded: true
          }
        },
        { identity },
        tick()
      )
    )
    return { sessionId: target.sessionId, clientMessageId, fingerprint }
  }
  const handOverPrompt = (
    clientMessageId: string,
    plannedScope: AgentJournalTurnScope = AGENT_JOURNAL_THREAD_SCOPE
  ) => dispatch({ clientMessageId, state: 'pending', turnScope: plannedScope, fence: 1 })
  /** Handed to the provider, which hasn't said yet where it went. */
  const submitPrompt = (
    clientMessageId: string,
    text: string,
    plannedScope?: AgentJournalTurnScope,
    from?: AgentJournalMessageItem['from']
  ) => {
    const send = queuePrompt(clientMessageId, text, from)
    handOverPrompt(clientMessageId, plannedScope)
    return send
  }
  const acceptPrompt = (
    clientMessageId: string,
    providerUuid: string,
    answeredInTurn?: { turn: AgentJournalItemIdentity; via: 'steer' }
  ) =>
    dispatch({
      clientMessageId,
      state: 'accepted',
      providerIdentity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: providerUuid },
      ...(answeredInTurn ? { answeredInTurn } : {}),
      fence: 1
    })
  /** What the Claude adapter reports once a frame places a send. */
  const settleLate = (
    settlement: Omit<Extract<JournalLateDispatchInput, { state: 'accepted' }>, 'state' | 'fence'>
  ) => dispatch({ ...settlement, state: 'accepted', fence: 1 })
  const admitPrompt = (
    clientMessageId: string,
    text: string,
    providerUuid: string,
    answeredInTurn?: { turn: AgentJournalItemIdentity; via: 'steer' },
    plannedScope?: AgentJournalTurnScope,
    from?: AgentJournalMessageItem['from']
  ) => {
    const send = submitPrompt(clientMessageId, text, plannedScope, from)
    acceptPrompt(clientMessageId, providerUuid, answeredInTurn)
    return send
  }
  return { queuePrompt, handOverPrompt, submitPrompt, acceptPrompt, settleLate, admitPrompt }
}

export function runStatusFeed({
  sessionId,
  provider,
  journal,
  now,
  turnScope
}: {
  sessionId: string
  provider: 'claude' | 'codex' | 'acp'
  journal: object
  now: () => number
  turnScope: () => AgentJournalTurnScope
}) {
  const server = new AgentHookServer()
  const location = {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    wslDistro: null,
    workspaceId: 'ws-example-1',
    workspaceKind: 'git-worktree'
  } as const
  const sessions = new Map([
    [
      sessionId,
      {
        params: { provider, location },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness journal stub satisfies status-feed publish without opening a worker thread
        journal: journal as never
      }
    ]
  ])
  return createStructuredAgentSessionHostStatusFeed({
    sessions,
    now,
    currentWork: async () => ({ turnScope }),
    deps: () => ({
      store: {
        getConversation: () => null,
        replacedRuntime: () => undefined,
        listConversations: () => [],
        isSessionTabRetired: () => false
      },
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      statusSink: {
        publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, evidence, p, authority) =>
          server.structuredChildWork.ingest(subject, evidence, p, authority),
        readChildWork: (subject) => server.structuredChildWork.views(subject),
        readChildWorkRecords: (subject) => server.structuredChildWork.records(subject),
        readChildWorkHandles: (subject) => server.structuredChildWork.handles(subject),
        readCommandDetail: (subject, childWorkId) =>
          server.structuredChildWork.commandDetail(subject, childWorkId)
      }
    })
  })
}

export function journalHead(db: Database.Database, sessionId: string) {
  const head = db
    .prepare('SELECT epoch,last_sequence FROM journal_chat_state WHERE session_id=?')
    .get(sessionId)
  return { epoch: String(head?.epoch), sequence: Number(head?.last_sequence) }
}

export function openRunJournal(
  sessionId: string,
  provider: 'claude' | 'codex' | 'acp',
  tick: () => number
) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-bg-work-'))
  const db = new Database(join(dir, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const epoch = 'e1'
  const target = { sessionId, epoch, ownerToken: 'owner-1' }
  const identity = {
    sessionId,
    workspaceId: 'ws-example-1',
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: provider,
    providerHandle: null
  }
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
  ).run('ws-example-1', sessionId, epoch)

  const reads = journalSqlReads({ point: async (req) => readJournalSqlPoint(db, req) }, sessionId)
  const prompts = promptAdmission({ db, dir, target, identity, tick })
  const writeItem = (
    itemIdentity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    opts?: Partial<JournalItemAppendOptions>
  ) => {
    const at = typeof opts?.observedAt === 'number' ? opts.observedAt : tick()
    inJournalTransaction(db, () =>
      runJournalSqlCommand(
        db,
        dir,
        {
          target,
          savedAt: at,
          operation: {
            kind: 'item',
            identity: itemIdentity,
            body,
            options: { turnScope: AGENT_JOURNAL_THREAD_SCOPE, ...opts, fence: 1, observedAt: at }
          }
        },
        at
      )
    )
  }
  const cursor = () => journalHead(db, sessionId)
  return { dir, db, epoch, reads, cursor, ...prompts, writeItem }
}
