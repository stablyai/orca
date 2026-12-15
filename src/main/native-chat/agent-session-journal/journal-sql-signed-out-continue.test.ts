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
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { applyJournalDomainDispatch } from './journal-domain-dispatch'
import { applyJournalDomainItem } from './journal-domain-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'
import {
  readJournalSqlSignedOutContinue,
  readJournalSqlSweepCut
} from './journal-sql-signed-out-continue'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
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
  dir = mkdtempSync(join(tmpdir(), 'orca-signed-out-continue-'))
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

function appendItem(
  itemId: string,
  body: AgentJournalItemBody,
  fence: number,
  turnItemId?: string
): string {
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
          fence,
          turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
        }
      },
      NOW
    )
  )
  return agentJournalItemKey(identity)
}

function submit(
  clientMessageId: string,
  origin: 'host' | 'client',
  fence: number,
  state: 'accepted' | 'rejected',
  at: number,
  automaticLimitParent?: string
): void {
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
          fence,
          handoverRecorded: true,
          origin,
          source: { kind: 'user' }
        }
      },
      { ...facts, automaticLimitParent },
      at
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input:
          state === 'accepted'
            ? { clientMessageId, fence, state: 'accepted', providerIdentity: null }
            : {
                clientMessageId,
                fence,
                state: 'rejected',
                ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
                  surface: 'rejection'
                })
              }
      },
      at
    )
  })
}

function appendFailedTurn(
  id: string,
  clientMessageId: string,
  fence: number,
  completedAt: number,
  failure: ReturnType<typeof agentSessionFailureFact>
): string {
  const turnItemId = appendItem(
    id,
    {
      kind: 'turn',
      turnId: id,
      userItemId: agentJournalSubmissionKey(clientMessageId),
      state: 'completed',
      outcome: 'failure',
      startedAt: completedAt - 400,
      completedAt
    },
    fence
  )
  appendItem(
    `status-${id}`,
    { kind: 'status', ...agentSessionFailureWords(failure, { surface: 'row' }), tone: 'error' },
    fence,
    turnItemId
  )
  return turnItemId
}

const readCuts = () => {
  const ctx = new JournalSqlStatusContext(new JournalSqlScope(db, target.sessionId, target.epoch))
  return {
    usageLimitCut: readJournalSqlUsageLimitCut(ctx),
    signedOutContinue: readJournalSqlSignedOutContinue(ctx)
  }
}

it('sees through signed-out host continues (failed turn, multi-hop, and refused submission) without leaking into usageLimitCut', () => {
  const resetsAt = NOW + 2 * HOUR
  submit('user-1', 'client', 1, 'accepted', NOW - 10_000)
  const turnItemId = appendFailedTurn(
    'turn-1',
    'user-1',
    1,
    NOW - 5_000,
    agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  )
  const tag = usageLimitContinueTag({ turnItemId, resetsAt })
  expect(readCuts().usageLimitCut).toMatchObject({ turnItemId, resetsAt, chain: 0, fence: 1 })
  expect(readCuts().signedOutContinue).toBeNull()

  const continue1 = usageLimitContinueMessageId(NOW, tag, '0000000000000001')
  submit(continue1, 'host', 2, 'accepted', NOW, turnItemId)
  appendFailedTurn('turn-2', continue1, 2, NOW + 500, agentSessionFailureFact('notSignedIn'))
  expect(readCuts()).toEqual({
    usageLimitCut: null,
    signedOutContinue: {
      turnItemId,
      resetsAt,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 5_000,
      signedOut: { at: NOW + 500, fence: 2 }
    }
  })

  const continue2 = usageLimitContinueMessageId(
    NOW + 2_000,
    usageLimitContinueTag({ turnItemId, resetsAt: NOW }),
    '0000000000000002'
  )
  submit(continue2, 'host', 3, 'rejected', NOW + 2_000, turnItemId)
  expect(readCuts()).toEqual({
    usageLimitCut: null,
    signedOutContinue: {
      turnItemId,
      resetsAt,
      chain: 0,
      fence: 1,
      turnEndedAt: NOW - 5_000,
      signedOut: { at: NOW + 2_000, fence: 3 }
    }
  })

  submit('user-after', 'client', 3, 'accepted', NOW + 4_000)
  appendFailedTurn(
    'turn-user',
    'user-after',
    3,
    NOW + 4_500,
    agentSessionFailureFact('notSignedIn')
  )
  expect(readCuts()).toEqual({ usageLimitCut: null, signedOutContinue: null })
})

it('does not repeat request-boundary SQLite queries for healthy completed chats', () => {
  submit('healthy-1', 'client', 1, 'accepted', NOW)
  appendItem(
    'turn-healthy-1',
    {
      kind: 'turn',
      turnId: 'turn-healthy-1',
      userItemId: agentJournalSubmissionKey('healthy-1'),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW,
      completedAt: NOW + 500
    },
    1
  )
  const countRows = (read: (ctx: JournalSqlStatusContext) => unknown) => {
    const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
    read(new JournalSqlStatusContext(scope))
    return scope.work.rows
  }
  const baseRows = countRows(readJournalSqlUsageLimitCut)
  expect(countRows(readJournalSqlSweepCut)).toBe(baseRows)
})

it.each(['worker', 'collision', 'client', 'marked', 'legacy', 'legacy miss', 'wrong', 'malformed'])(
  'classifies %s after a limit on cold read',
  (mode) => {
    const worker = '1797347370352-d21370c7e406499e976e042f25f66779'
    const resetsAt = NOW + HOUR
    const limit = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
    const first = mode === 'worker' ? 'initial' : worker
    submit(first, 'host', 1, 'accepted', NOW)
    const parent = appendFailedTurn('first', first, 1, NOW + 500, limit)
    expect(readCuts().usageLimitCut).toMatchObject({ chain: 0 })
    const tag = usageLimitContinueTag({
      turnItemId: parent,
      resetsAt: mode === 'marked' || mode === 'legacy miss' ? NOW : resetsAt
    })
    const next =
      mode === 'worker' ? worker : usageLimitContinueMessageId(NOW + 1000, tag, '0123456789abcdef')
    submit(
      next,
      mode === 'client' ? 'client' : 'host',
      2,
      'accepted',
      NOW + 1000,
      mode === 'marked'
        ? parent
        : mode === 'wrong'
          ? 'wrong'
          : mode === 'malformed'
            ? ''
            : undefined
    )
    if (mode.startsWith('legacy')) {
      db.prepare(
        "UPDATE journal_submission_attempts SET facts_json=json_remove(facts_json,'$.admission.automaticLimitParent') WHERE message_id=?"
      ).run(next)
    }
    const last = appendFailedTurn('last', next, 2, NOW + 1500, limit)
    db.close()
    db = new Database(join(dir, 'journal.db'))
    const cut = readCuts().usageLimitCut
    if (mode === 'wrong' || mode === 'malformed') {
      expect(cut).toBeNull()
    } else {
      expect(cut).toMatchObject({
        turnItemId: last,
        chain: mode === 'legacy' || mode === 'marked' ? 1 : 0
      })
    }
  }
)
