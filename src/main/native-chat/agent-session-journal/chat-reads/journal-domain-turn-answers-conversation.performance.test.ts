import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../items/journal-domain-item'
import { readJournalDomainTurnAnswersConversation } from './journal-domain-turn-attribution'
import { JournalSqlScope } from './journal-sql-scope'
import { codexTurnLifecycleIdentity } from '../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

const CONVERSATION = { source: 'slack' as const, externalId: 'T1:C1:1712.000100:UBOT' }
const OTHER_CONVERSATION = { source: 'slack' as const, externalId: 'T1:C1:1712.000999:UBOT' }

const dirs: string[] = []
const dbs: Database[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedTurn({
  openerMatches,
  steers,
  matchingSteerIndex
}: {
  openerMatches: boolean
  steers: number
  matchingSteerIndex?: number
}) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-turn-answers-'))
  dirs.push(dir)
  const db = new Database(join(dir, 'journal.sqlite'))
  dbs.push(db)
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`
  ).run()

  const target = { sessionId: 'chat', epoch: 'epoch' }
  const turnIdentity = codexTurnLifecycleIdentity('chat', 'turn-1')
  const turnItemId = agentJournalItemKey(turnIdentity)
  const facts = {
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    }
  }
  let now = 1000
  let ordinal = 1

  const stampFor = (conv: { source: 'slack'; externalId: string }, deliveryId: string) => ({
    account: 'acct-1',
    conversation: conv,
    deliveryId
  })

  const addMessage = (
    id: string,
    via: 'start' | 'steer',
    stamped: { source: 'slack'; externalId: string } | null
  ) => {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: id }],
      ...(stamped ? { origin: 'connector', connectorDelivery: stampFor(stamped, `d-${id}`) } : {})
    }
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
          fence: 1,
          origin: 'client',
          source: { kind: 'agent' },
          handoverRecorded: true
        }
      },
      facts,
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
          state: 'pending',
          turnScope: via === 'steer' ? { kind: 'turn', turnItemId } : { kind: 'thread' }
        }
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
          providerIdentity: {
            provider: 'codex',
            threadId: 'thread',
            turnId: 'echo',
            ordinal: ordinal++
          },
          answeredInTurn: { turn: turnIdentity, via }
        }
      },
      now++
    )
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    addMessage('opener', 'start', openerMatches ? CONVERSATION : null)
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: turnIdentity,
        body: {
          kind: 'turn',
          turnId: 'turn-1',
          state: 'running',
          userItemId: agentJournalSubmissionKey('opener')
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
    for (let i = 0; i < steers; i++) {
      const conv = i === matchingSteerIndex ? CONVERSATION : OTHER_CONVERSATION
      addMessage(`steer-${i}`, 'steer', conv)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  return { db, target }
}

describe('readJournalDomainTurnAnswersConversation perf contract', () => {
  it('stops on a matching opener without scanning steers at N=10 and N=100', () => {
    for (const steers of [10, 100]) {
      const { db, target } = seedTurn({ openerMatches: true, steers })
      const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
      expect(readJournalDomainTurnAnswersConversation(scope, 'turn-1', CONVERSATION)).toBe(true)
      expect(scope.work.rows).toBe(0)
      expect(scope.work.decodedBytes).toBe(0)
    }
  })

  it('stops at the first matching steer without examining trailing steers', () => {
    const { db, target } = seedTurn({ openerMatches: false, steers: 100, matchingSteerIndex: 0 })
    const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
    expect(readJournalDomainTurnAnswersConversation(scope, 'turn-1', CONVERSATION)).toBe(true)
    expect(scope.work.rows).toBe(1)
  })

  it('returns false when neither opener nor any steer matches the conversation', () => {
    const { db, target } = seedTurn({ openerMatches: false, steers: 5 })
    const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
    expect(readJournalDomainTurnAnswersConversation(scope, 'turn-1', CONVERSATION)).toBe(false)
    expect(scope.work.rows).toBe(5)
  })
})
