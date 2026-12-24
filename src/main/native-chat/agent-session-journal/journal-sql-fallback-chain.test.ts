import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import Database from '../../sqlite/sync-database'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { applyJournalDomainDispatch } from './dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from './items/journal-domain-item'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from './status/journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'

const NOW = 1_800_000_000_000
const target = { sessionId: 'chat-1', epoch: 'e' }
const facts = {
  identity: {
    ...target,
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: null
  }
}

let dir = ''
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-fallback-chain-'))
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

const inWriter = (write: () => void) => {
  db.exec('BEGIN IMMEDIATE')
  write()
  db.exec('COMMIT')
}

function appendItem(itemId: string, body: AgentJournalItemBody, turnItemId?: string): string {
  const identity = { provider: 'codex' as const, threadId: 't', turnId: itemId, ordinal: 0 }
  inWriter(() =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity,
        body,
        options: {
          fence: 1,
          turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
        }
      },
      NOW
    )
  )
  return agentJournalItemKey(identity)
}

function submit(clientMessageId: string, origin: 'host' | 'client', at: number): void {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'go' }]
  }
  inWriter(() => {
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat-1', body),
          fence: 1,
          handoverRecorded: true,
          origin,
          source: { kind: 'user' }
        }
      },
      facts,
      at
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId, fence: 1, state: 'accepted', providerIdentity: null }
      },
      at
    )
  })
}

function limitedTurn(id: string, clientMessageId: string, at: number, resetsAt?: number) {
  const turnItemId = appendItem(id, {
    kind: 'turn',
    turnId: id,
    userItemId: agentJournalSubmissionKey(clientMessageId),
    state: 'completed',
    outcome: 'failure',
    startedAt: at - 400,
    completedAt: at
  })
  const failure = agentSessionFailureFact('usageLimitReached', {
    usageLimit: resetsAt === undefined ? {} : { resetsAt }
  })
  appendItem(
    `status-${id}`,
    { kind: 'status', ...agentSessionFailureWords(failure, { surface: 'row' }), tone: 'error' },
    turnItemId
  )
  return turnItemId
}

const readCut = () =>
  readJournalSqlUsageLimitCut(
    new JournalSqlStatusContext(new JournalSqlScope(db, target.sessionId, target.epoch))
  )

it('counts a fallback move on a limit with no reset toward the continue chain cap', () => {
  submit('user-1', 'client', NOW - 100_000)
  let turnItemId = limitedTurn('turn-0', 'user-1', NOW - 99_000)
  expect(readCut()).toMatchObject({ turnItemId, chain: 0 })
  expect(readCut()?.resetsAt).toBeUndefined()

  let at = NOW - 90_000
  let resetsAt: number | undefined
  for (let hop = 1; hop <= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT; hop++) {
    const id = usageLimitContinueMessageId(
      at,
      usageLimitContinueTag({ turnItemId, resetsAt }),
      hop.toString(16).padStart(16, '0')
    )
    submit(id, 'host', at)
    resetsAt = at + 5_000
    turnItemId = limitedTurn(`turn-${hop}`, id, at + 1_000, resetsAt)
    expect(readCut()).toMatchObject({ turnItemId, chain: hop })
    at += 10_000
  }
})
