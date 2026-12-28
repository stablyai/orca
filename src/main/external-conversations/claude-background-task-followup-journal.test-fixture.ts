import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/items/journal-domain-item'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { runJournalSqlCommand } from '../native-chat/agent-session-journal/writing/journal-sql-command-dispatch'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import type { JournalItemAppendOptions } from '../native-chat/agent-session-journal/journal-store-contracts'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import Database from '../sqlite/sync-database'

export const FOLDER_ID = 'example-bg-workspace'
export const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
export const CLAUDE_SESSION = 'claude-session-example-1'
export const THREAD = {
  source: 'slack' as const,
  externalId: 'T0EXAMPLE:C0EXAMPLE:1700000100.000100:U0EXAMPLE'
}
export const OTHER_THREAD = {
  source: 'slack' as const,
  externalId: 'T0EXAMPLE:C0EXAMPLE:1700000100.000999:U0EXAMPLE'
}
export const NOW = 1_700_000_200_000
export const posted = (message: string) => [
  { origin: 'delivery', externalId: THREAD.externalId, message }
]

export const slackOpenerBody = (deliveryId: string, text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  origin: 'connector',
  connectorConversation: THREAD,
  connectorDelivery: { account: 'acct-example', conversation: THREAD, deliveryId },
  blocks: [{ type: 'text', text }]
})
export const localOpenerBody = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})
export const assistantTextFrame = (uuid: string, text: string) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'text', text }] }
})
export const bgBashFrame = (uuid: string, toolUseId: string, command = 'pnpm test') => ({
  type: 'assistant',
  uuid,
  message: {
    role: 'assistant',
    content: [
      { type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, run_in_background: true } }
    ]
  }
})
export const taskStartedFrame = (taskId: string, toolUseId: string) => ({
  type: 'system',
  subtype: 'task_started',
  task_id: taskId,
  tool_use_id: toolUseId,
  task_type: 'local_bash',
  is_backgrounded: true,
  description: 'Background command',
  uuid: `started-${taskId}`
})
export const taskUpdatedFrame = (uuid: string, taskId: string, endTime: number) => ({
  type: 'system',
  subtype: 'task_updated',
  task_id: taskId,
  patch: { status: 'completed', end_time: endTime },
  uuid
})
export const taskNotificationFrame = (
  uuid: string,
  taskId: string,
  toolUseId?: string,
  summary = 'Task done'
) => ({
  type: 'system',
  subtype: 'task_notification',
  task_id: taskId,
  ...(toolUseId ? { tool_use_id: toolUseId } : {}),
  status: 'completed',
  summary,
  uuid
})
export const resultFrame = (uuid: string, result: string) => ({
  type: 'result',
  subtype: 'success',
  uuid,
  result
})

export function createFollowupJournalDb(sessionId: string) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-bg-followup-'))
  const db = new Database(join(dir, 'journal.sqlite'))
  const orchDb = new OrchestrationDb(join(dir, 'orch.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const epoch = 'e1'
  const target = { sessionId, epoch, ownerToken: 'owner-1' }
  const identity = {
    sessionId,
    workspaceId: WORKTREE_ID,
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'claude' as const,
    providerHandle: null
  }
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
  ).run(WORKTREE_ID, sessionId, epoch)

  const reads = journalSqlReads({ point: async (req) => readJournalSqlPoint(db, req) }, sessionId)
  let closed = false
  let pendingWrites: Promise<unknown> = Promise.resolve()

  const runTx = <T>(fn: () => T): T => {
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

  const writeItem = (
    itemIdentity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    writeOptions?: Partial<JournalItemAppendOptions>
  ) => {
    const at = typeof writeOptions?.observedAt === 'number' ? writeOptions.observedAt : NOW
    pendingWrites = pendingWrites.then(async () => {
      if (closed) {
        return
      }
      await runTx(() =>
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
              options: {
                turnScope: AGENT_JOURNAL_THREAD_SCOPE,
                ...writeOptions,
                fence: 1,
                observedAt: at
              }
            }
          },
          at
        )
      )
    })
  }

  const admitUserMessage = (
    clientMessageId: string,
    body: AgentJournalMessageItem,
    at: number,
    turnScope?: { kind: 'turn'; turnItemId: string }
  ) => {
    runTx(() =>
      applyJournalDomainSubmission(
        db,
        dir,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, body),
            fence: 1,
            handoverRecorded: true,
            origin: 'client',
            source: { kind: 'user' },
            ...(turnScope ? { turnScope } : {})
          }
        },
        { identity },
        at
      )
    )
    return agentJournalSubmissionKey(clientMessageId)
  }

  /** Handed to Claude, which hasn't said yet that it read it. */
  const handOverUserMessage = async (clientMessageId: string, at: number) => {
    await pendingWrites
    await runTx(() =>
      runJournalSqlCommand(
        db,
        dir,
        {
          target,
          savedAt: at,
          operation: {
            kind: 'dispatch',
            input: {
              clientMessageId,
              state: 'pending',
              turnScope: AGENT_JOURNAL_THREAD_SCOPE,
              fence: 1
            }
          }
        },
        at
      )
    )
  }

  const acceptUserDispatch = async (
    clientMessageId: string,
    uuid: string,
    at: number,
    answeredInTurn?: { turn: AgentJournalItemIdentity; via: 'start' | 'steer' }
  ) => {
    await pendingWrites
    await runTx(() =>
      runJournalSqlCommand(
        db,
        dir,
        {
          target,
          savedAt: at,
          operation: {
            kind: 'dispatch',
            input: {
              clientMessageId,
              state: 'accepted',
              providerIdentity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid },
              fence: 1,
              ...(answeredInTurn ? { answeredInTurn } : {})
            }
          }
        },
        at
      )
    )
  }

  const addInterveningTurn = async (
    tag: string,
    at: number,
    extraAssistantMessages?: { count: number; bodyText: string }
  ) => {
    const clientMessageId = `msg-${tag}`
    const userUuid = `u-${tag}`
    const userItemId = admitUserMessage(clientMessageId, localOpenerBody(`Ask ${tag}`), at)
    await acceptUserDispatch(clientMessageId, userUuid, at + 1)
    const turnIdentity = claudeTurnLifecycleIdentity(CLAUDE_SESSION, userUuid)
    const turnItemId = agentJournalItemKey(turnIdentity)
    runTx(() => {
      applyJournalDomainItem(
        db,
        target,
        {
          kind: 'item',
          identity: turnIdentity,
          body: { kind: 'turn', turnId: userUuid, state: 'completed', userItemId, startedAt: at },
          options: { turnScope: AGENT_JOURNAL_THREAD_SCOPE, fence: 1, observedAt: at + 2 }
        },
        at + 2
      )
      const scope = { kind: 'turn' as const, turnItemId }
      const count = extraAssistantMessages?.count ?? 1
      const text = extraAssistantMessages?.bodyText ?? `Answer ${tag}`
      for (let i = 0; i < count; i += 1) {
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: `a-${tag}-${i}` },
            body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
            options: { turnScope: scope, fence: 1, observedAt: at + 3 + i }
          },
          at + 3 + i
        )
      }
    })
  }

  return {
    orchDb,
    reads,
    writeItem,
    admitUserMessage,
    handOverUserMessage,
    acceptUserDispatch,
    addInterveningTurn,
    flushWrites: () => pendingWrites,
    currentContextCursor: () => {
      const head = db
        .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
        .get(sessionId, epoch)
      return { epoch, sequence: Number(head?.last_sequence ?? 0) }
    },
    close: () => {
      closed = true
      orchDb.close()
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
