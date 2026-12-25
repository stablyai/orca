import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { AgentJournalSubmissionSchema } from '../../../shared/agent-session/journal/agent-session-journal-submission-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainDispatch } from './dispatch/journal-domain-dispatch'
import { readJournalDomainSubmissionAttempt } from './submissions/journal-domain-submission-records'
import { strictJournalInputSource } from './input-order/journal-input-source-schema'
import type { JournalSubmissionRow } from './durable-rows/journal-row-schema'
import { journalSubmissionFromRow } from './submissions/journal-submission-fold'

it('retains the admitted bot owner through dispatch settlement, storage codecs and restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-bot-owner-'))
  const file = join(directory, 'journal.sqlite')
  let db = new Database(file)
  const target = { sessionId: 'chat', epoch: 'epoch' }
  const owner = { kind: 'bot' as const, botId: 'bot-a', chatSessionId: 'chat' }
  try {
    migrateJournalDomainSchema(db)
    ensureAgentSessionAttachmentClaimTables(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',10,1)`).run()
    db.exec('BEGIN IMMEDIATE')
    applyJournalDomainSubmission(
      db,
      directory,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: 'send',
          fence: 1,
          payloadFingerprint: 'fingerprint',
          origin: 'host',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'work' }] }
        }
      },
      {
        identity: {
          ...target,
          workspaceId: 'workspace',
          hostId: 'local',
          agent: 'codex',
          providerHandle: codexProviderHandle('thread')
        },
        botUsageOwner: owner
      },
      100
    )
    db.exec('COMMIT')
    owner.botId = 'bot-b'
    db.exec('BEGIN IMMEDIATE')
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: 'send', fence: 1, state: 'accepted', providerIdentity: null }
      },
      110
    )
    db.exec('COMMIT')
    db.close()
    db = new Database(file)
    const submission = readJournalDomainSubmissionAttempt(db, target, 'send')!.submission
    expect(AgentJournalSubmissionSchema.parse(submission).botUsageOwner).toEqual({
      kind: 'bot',
      botId: 'bot-a',
      chatSessionId: 'chat'
    })
    const source: JournalSubmissionRow = {
      kind: 'submission',
      v: 1,
      epoch: 'epoch',
      seq: 11,
      fence: 1,
      ts: 100,
      clientMessageId: 'send',
      payloadFingerprint: 'fingerprint',
      providerHandle: { kind: 'codex', threadId: 'thread' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'work' }] },
      botUsageOwner: submission.botUsageOwner
    }
    expect(strictJournalInputSource.parse(source)).toEqual(source)
    expect(journalSubmissionFromRow(source).botUsageOwner).toEqual({
      kind: 'bot',
      botId: 'bot-a',
      chatSessionId: 'chat'
    })
    expect(
      AgentJournalSubmissionSchema.parse({ ...submission, botUsageOwner: undefined }).botUsageOwner
    ).toBeUndefined()
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
