import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  isSubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { readAttachmentCheck } from './queued-messages/journal-attachment-check'
import { applyJournalDomainGenerationSettlement } from './journal-domain-generation-settlement'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import { applyJournalDomainControlCommand } from './journal-domain-control-command'
import { applyJournalDomainContextCommand } from './journal-domain-context-command'
import { readJournalDomainQueuePauses } from './journal-domain-queue-reads'
import { applyJournalDomainQueueCommand } from './journal-domain-queue-command'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

const NOW = 1_800_000_000_000
const target = { sessionId: 'chat-1', epoch: 'e' }
let dir = ''
let db: Database
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-failed-start-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('workspace','chat-1','e',10,1)`
  ).run()
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const inWriter = (write: () => void): void => {
  db.exec('BEGIN IMMEDIATE')
  try {
    write()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function returnedWriterCard() {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'continue' }]
  }
  const rejection = agentSessionFailureFact('conversationOpenElsewhere')
  if (!isSubmissionRejectionFact(rejection)) {
    throw new Error('expected a submission rejection')
  }
  const send = (id: string, threadId = 'original') =>
    inWriter(() => {
      applyJournalDomainSubmission(
        db,
        dir,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId: id,
            body,
            origin: 'client',
            fence: 1,
            handoverRecorded: true,
            payloadFingerprint: agentSessionSendBodyFingerprint(target.sessionId, body)
          },
          ...(id === 'direct'
            ? {}
            : {
                consume: {
                  messageId: 'direct',
                  expect: 'returned' as const,
                  attachmentCheck: readAttachmentCheck(
                    db,
                    target,
                    { mode: 'edit', messageId: 'direct' },
                    null
                  )!.expected,
                  botRetry: true as const
                }
              })
        },
        {
          ...(id === 'direct' ? { writerTarget: 'original-destination' } : {}),
          identity: {
            ...target,
            workspaceId: 'workspace',
            hostId: 'local',
            agent: 'codex',
            providerHandle: codexProviderHandle(threadId)
          }
        },
        NOW
      )
    })
  const reject = (id: string) =>
    inWriter(() => {
      applyJournalDomainGenerationSettlement(
        db,
        target,
        {
          kind: 'start-failure-settle',
          input: {
            startKey: id,
            clientMessageId: id,
            fence: 1,
            ...agentSessionFailureWords(rejection, { surface: 'rejection' })
          }
        },
        NOW
      )
    })
  send('direct')
  reject('direct')
  return { send, reject, body }
}

it('honors Stop even when a clear on another waiting message hides the pause banner', () => {
  inWriter(() => {
    applyJournalDomainQueueCommand(
      db,
      dir,
      target,
      {
        kind: 'queue-insert',
        input: {
          messageId: 'waiting',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'waiting' }] },
          unattended: false,
          deliveryMode: 'queue'
        }
      },
      NOW
    )
    applyJournalDomainContextCommand(
      db,
      target,
      {
        kind: 'context-clear',
        boundary: { operationId: 'clear-before-retry', afterFence: 1, clearedAt: NOW }
      },
      NOW
    )
  })
  const { send } = returnedWriterCard()
  inWriter(() => {
    applyJournalDomainControlCommand(
      db,
      target,
      { kind: 'stop', event: { reason: 'user-stop' }, fence: 1 },
      {},
      NOW
    )
  })
  expect(readJournalDomainQueuePauses(db, target, null).map((p) => p.reason)).toEqual([
    'stopped',
    'cleared'
  ])
  expect(() => send('while-stopped')).toThrow(
    expect.objectContaining({
      refusal: expect.objectContaining({ message: expect.stringContaining('Resume the queue') })
    })
  )
  expect(journalDomainQueueRow(db, target, 'direct')?.card.state).toBe('returned')
  inWriter(() => {
    applyJournalDomainControlCommand(db, target, { kind: 'queue-resume', fence: 1 }, {}, NOW)
  })
  send('after-resume')
  expect(journalDomainQueueRow(db, target, 'direct')?.card.consumedAs).toBe('after-resume')
})

it('keeps a writer-conflict card on its original Codex thread and blocks a retry after a late echo', () => {
  const { send, reject, body } = returnedWriterCard()
  expect(() => send('wrong', 'other')).toThrow(
    expect.objectContaining({
      refusal: expect.objectContaining({
        code: 'agent_session_operation_invalid',
        message: expect.stringContaining('original Codex thread')
      })
    })
  )
  inWriter(() => {
    applyJournalDomainQueueCommand(
      db,
      dir,
      target,
      {
        kind: 'queue-insert',
        input: { messageId: 'waiting', body, unattended: false, deliveryMode: 'queue' }
      },
      NOW
    )
    applyJournalDomainControlCommand(
      db,
      target,
      { kind: 'queue-reopen-mark', fence: 1, cause: 'close' },
      {},
      NOW
    )
  })
  expect(() => send('paused')).toThrow(
    expect.objectContaining({
      refusal: expect.objectContaining({ message: expect.stringContaining('Resume the queue') })
    })
  )
  inWriter(() => {
    applyJournalDomainControlCommand(db, target, { kind: 'queue-resume', fence: 1 }, {}, NOW)
  })
  send('retry')
  expect(() => send('race')).toThrow(/no longer returned/)
  reject('retry')
  db.prepare(
    "UPDATE journal_submission_attempts SET echo_observed=1 WHERE message_id='direct'"
  ).run()
  expect(() => send('duplicate')).toThrow(
    expect.objectContaining({
      refusal: expect.objectContaining({
        code: 'agent_session_operation_invalid',
        message: expect.stringContaining('delivery')
      })
    })
  )
  expect(journalDomainQueueRow(db, target, 'direct')?.card.state).toBe('returned')
  expect(db.prepare('SELECT count(*) AS n FROM journal_submission_attempts').get()?.n).toBe(2)
})

/** A senderless host send whose agent then failed to start. */
function failedStart(id: string, origin: 'host' | undefined): void {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Ada mentioned you with @Bea in its reply' }]
  }
  const fact = agentSessionFailureFact('notSignedIn')
  if (!isSubmissionRejectionFact(fact)) {
    throw new Error('notSignedIn never rejects a message')
  }
  inWriter(() => {
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence: 1,
          handoverRecorded: true,
          ...(origin ? { origin } : {})
        }
      },
      {
        identity: {
          ...target,
          workspaceId: 'workspace',
          hostId: 'host',
          agent: 'claude',
          providerHandle: null
        }
      },
      NOW
    )
    applyJournalDomainGenerationSettlement(
      db,
      target,
      {
        kind: 'start-failure-settle',
        input: {
          startKey: id,
          clientMessageId: id,
          fence: 1,
          ...agentSessionFailureWords(fact, { surface: 'rejection' })
        }
      },
      NOW
    )
  })
}

it("keeps a room post another bot handed off when the bot's start fails, but not Orca's own continue", () => {
  failedStart('handoff', undefined)
  failedStart('continue', 'host')
  expect(journalDomainQueueRow(db, target, 'handoff')?.card).toMatchObject({
    state: 'returned',
    unattended: true
  })
  expect(journalDomainQueueRow(db, target, 'continue')).toBeNull()
})
