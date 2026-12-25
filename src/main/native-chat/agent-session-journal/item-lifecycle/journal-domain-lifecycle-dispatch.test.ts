import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  isSubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../../agent-session-attachments/agent-session-attachment-claims'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../journal-domain-submission-admission'
import { applyJournalDomainGenerationSettlement } from './journal-domain-generation-settlement'
import { journalDomainQueueRow } from '../journal-domain-queue-rows'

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
