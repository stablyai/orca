import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionCommandTurn } from '../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainItem, type JournalDomainItemWrite } from './journal-domain-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { readJournalSqlQueue } from './journal-sql-queue-read'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'
import { reportedTurnItemId } from './queued-messages/journal-queue-failure-policy'

function createTestJournal() {
  const db = new Database(':memory:')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES('chat','workspace','epoch',0,1)`
  ).run()
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const append = (item: JournalDomainItemWrite, now = 1_800_000_000_000) =>
    applyJournalDomainItem(db, target, item, now)
  const mailHold = () =>
    readJournalSqlQueue(scope, { kind: 'failure-holds', facts: { reopenFloor: null } })
  const pauses = () => readJournalSqlQueue(scope, { kind: 'pauses', facts: { reopenFloor: null } })
  const usageLimitCut = () => readJournalSqlUsageLimitCut(new JournalSqlStatusContext(scope))
  return { db, append, mailHold, pauses, usageLimitCut }
}

it('does not hold the queue when an automatic /compact command turn fails on usageLimitReached (#64007)', () => {
  const { db, append, mailHold, pauses, usageLimitCut } = createTestJournal()
  const now = 1_800_000_000_000
  const userTurn = { provider: 'orca' as const, clientMessageId: 'user-turn-1' }
  const command = structuredAgentSessionCommandTurn('idle-compact-1')
  try {
    db.exec('BEGIN IMMEDIATE')
    append({
      kind: 'item',
      identity: userTurn,
      body: { kind: 'turn', turnId: 'user-turn-1', state: 'completed', outcome: 'success' },
      options: { fence: 1, turnScope: { kind: 'thread' } }
    })
    append({
      kind: 'item',
      identity: { provider: 'orca', clientMessageId: 'compact-user-msg' },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/compact' }],
        command: { name: 'compact', idle: true }
      },
      options: { fence: 1, turnScope: { kind: 'thread' } }
    })
    append({
      kind: 'item',
      identity: command.identity,
      body: {
        kind: 'turn',
        turnId: command.turnId,
        state: 'running',
        userItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'compact-user-msg' })
      },
      options: { fence: 1, turnScope: { kind: 'thread' } }
    })
    append({
      kind: 'item',
      identity: { provider: 'orca', clientMessageId: 'compact-usage-limit' },
      body: {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: now + 60_000 } }),
          { surface: 'row' }
        )
      },
      options: { fence: 1, turnScope: { kind: 'turn', turnItemId: command.itemId } }
    })
    append({
      kind: 'item',
      identity: command.identity,
      body: {
        kind: 'turn',
        turnId: command.turnId,
        state: 'completed',
        outcome: 'failure',
        userItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'compact-user-msg' })
      },
      options: { fence: 1, turnScope: { kind: 'thread' } }
    })
    db.exec('COMMIT')

    expect(mailHold()).toEqual({ kind: 'failure-holds', held: false })
    expect(pauses()).toEqual({ kind: 'pauses', pauses: [] })
    expect(usageLimitCut()).toBeNull()
    expect(
      reportedTurnItemId({
        itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'compact-usage-limit' }),
        revision: 0,
        sequence: 4,
        observedAt: now,
        turnScope: { kind: 'turn', turnItemId: command.itemId },
        body: {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: now + 60_000 } }),
            { surface: 'row' }
          )
        }
      })
    ).toBeNull()
  } finally {
    db.close()
  }
})

it('still holds the queue when a non-command turn fails on usageLimitReached', () => {
  const { db, append, mailHold, usageLimitCut } = createTestJournal()
  const now = 1_800_000_000_000
  const turn = { provider: 'orca' as const, clientMessageId: 'user-turn-2' }
  const turnItemId = agentJournalItemKey(turn)
  try {
    db.exec('BEGIN IMMEDIATE')
    append({
      kind: 'item',
      identity: turn,
      body: { kind: 'turn', turnId: 'user-turn-2', state: 'completed', outcome: 'failure' },
      options: { fence: 1, turnScope: { kind: 'thread' } }
    })
    append({
      kind: 'item',
      identity: { provider: 'orca', clientMessageId: 'user-usage-limit' },
      body: {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: now + 60_000 } }),
          { surface: 'row' }
        )
      },
      options: { fence: 1, turnScope: { kind: 'turn', turnItemId } }
    })
    db.exec('COMMIT')

    expect(mailHold()).toEqual({ kind: 'failure-holds', held: true })
    expect(usageLimitCut()).toMatchObject({ turnItemId, resetsAt: now + 60_000 })
  } finally {
    db.close()
  }
})
