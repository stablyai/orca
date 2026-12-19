import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainDispatch } from './journal-domain-dispatch'
import { applyJournalDomainItem } from './journal-domain-item'
import { readJournalDomainDispatchItem } from './journal-domain-dispatch-placement'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalDomainRestartCut } from './journal-sql-restart-cut'
import { journalDomainSubmission } from './journal-domain-status-inputs'
import { JournalSqlScope } from './journal-sql-scope'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { codexTurnLifecycleIdentity } from '../../codex/structured/journal/codex-structured-journal-translation-turns'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AgentJournalSubmissionSchema } from '../../../shared/agent-session/journal/agent-session-journal-submission-schema'
import { savedRewindKeys } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'

const opened: { directory: string; db: Database }[] = []
afterEach(() => {
  for (const { directory, db } of opened.splice(0)) {
    // An open file cannot be removed on Windows.
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

const target = { sessionId: 'chat', epoch: 'epoch' }
const facts = {
  identity: {
    sessionId: 'chat',
    workspaceId: 'workspace',
    hostId: 'host',
    agent: 'codex' as const,
    providerHandle: codexProviderHandle('thread')
  }
}

function journal() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-steer-placement-'))
  const db = new Database(join(directory, 'journal.sqlite'))
  opened.push({ directory, db })
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`).run()
  // Every write below needs the writer's transaction; the throwaway file never commits.
  db.exec('BEGIN IMMEDIATE')
  let now = 1_800_000_000_000
  const send = (id: string) => {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: id }]
    }
    applyJournalDomainSubmission(
      db,
      directory,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint('chat', body),
          fence: 1,
          origin: 'client',
          source: { kind: 'user' },
          handoverRecorded: true
        }
      },
      facts,
      now++
    )
  }
  const openTurn = (turnId: string, opener: string, failedAt?: number) =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: codexTurnLifecycleIdentity('chat', turnId),
        body: {
          kind: 'turn',
          turnId,
          state: failedAt === undefined ? 'running' : 'completed',
          ...(failedAt === undefined ? {} : { outcome: 'failure' as const, completedAt: failedAt }),
          userItemId: agentJournalSubmissionKey(opener)
        },
        options: { turnScope: { kind: 'thread' }, fence: 1 }
      },
      now++
    )
  const acceptSteer = (id: string, turnId: string, via: 'start' | 'steer' = 'steer') =>
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId: id,
          fence: 1,
          state: 'accepted',
          providerIdentity: { provider: 'orca', clientMessageId: id },
          answeredInTurn: { turn: codexTurnLifecycleIdentity('chat', turnId), via }
        }
      },
      now++
    )
  /** A Stop cut the steer off before the agent read it; the host reports it late, as ACP does. */
  const stopSteer = (id: string) =>
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'late-dispatch',
        input: {
          clientMessageId: id,
          fence: 1,
          state: 'accepted',
          providerIdentity: { provider: 'orca', clientMessageId: id },
          notAnswered: 'stop'
        }
      },
      now++
    )
  const submission = (id: string) =>
    journalDomainSubmission(new JournalSqlScope(db, target.sessionId, target.epoch), id)
  const scope = (id: string) =>
    readJournalDomainDispatchItem(db, target, agentJournalSubmissionKey(id))?.item.turnScope
  const answeringTurn = (id: string) =>
    journalDomainSubmission(new JournalSqlScope(db, target.sessionId, target.epoch), id)
      ?.answeredInTurn?.turnItemId
  const movedOn = () => readJournalDomainRestartCut(db, target).movedOn
  return {
    db,
    target,
    send,
    openTurn,
    acceptSteer,
    stopSteer,
    submission,
    scope,
    answeringTurn,
    movedOn
  }
}

describe('a steer answered in a turn', () => {
  it('stays where it was sent when it joined a turn already running', () => {
    // The usual steer: the agent takes the message into the turn it is running.
    const chat = journal()
    chat.send('m1')
    chat.openTurn('t1', 'm1')
    chat.send('m2')
    const before = chat.scope('m2')
    chat.acceptSteer('m2', 't1')
    const turnItemId = chat.answeringTurn('m2')!
    expect(turnItemId).toBeDefined()
    expect(chat.scope('m2')).toEqual(before)
    chat.acceptSteer('m1', 't1', 'start')
    const resetsAt = 1_800_003_600_000
    chat.openTurn('t1', 'm1', 50)
    const fact = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
    const body = { kind: 'status' as const, ...agentSessionFailureWords(fact, { surface: 'row' }) }
    const identity = { provider: 'orca' as const, clientMessageId: 't1-limit' }
    const options = { turnScope: { kind: 'turn' as const, turnItemId }, fence: 1 }
    applyJournalDomainItem(chat.db, chat.target, { kind: 'item', identity, body, options }, 51)
    const ctx = new JournalSqlStatusContext(
      new JournalSqlScope(chat.db, chat.target.sessionId, chat.target.epoch)
    )
    expect(readJournalSqlUsageLimitCut(ctx)).toMatchObject({ turnItemId, resetsAt, chain: 0 })
  })

  it('moves into the turn when that turn began after the message was sent', () => {
    // The agent read the waiting messages together, in a turn opened for an earlier one.
    const chat = journal()
    chat.send('m1')
    chat.send('m2')
    chat.openTurn('t1', 'm1')
    chat.acceptSteer('m2', 't1')
    const turnItemId = chat.answeringTurn('m2')
    expect(turnItemId).toBeDefined()
    expect(chat.scope('m2')).toEqual({ kind: 'turn', turnItemId })
  })
})

describe('a steer a Stop cut off before the agent read it', () => {
  it('saves the marker with its acceptance and keeps the message where it was sent', () => {
    const chat = journal()
    chat.send('m1')
    chat.openTurn('t1', 'm1')
    chat.send('m2')
    const before = chat.scope('m2')
    chat.stopSteer('m2')

    const saved = chat.submission('m2')
    expect(saved).toMatchObject({ dispatchState: 'accepted', notAnswered: 'stop' })
    expect(saved?.answeredInTurn).toBeUndefined()
    expect(chat.scope('m2')).toEqual(before)
    // Clients read the key through the submission schema; rewind keeps the message.
    expect(AgentJournalSubmissionSchema.parse(saved)).toMatchObject({ notAnswered: 'stop' })
    expect(savedRewindKeys([saved!]).omitted.size).toBe(0)
  })

  it('is not one of the messages a rewind or fork leaves out', () => {
    const chat = journal()
    chat.send('m1')
    chat.openTurn('t1', 'm1')
    chat.send('m2')
    chat.stopSteer('m2')
    const keys = savedRewindKeys([chat.submission('m2')!])
    const itemId = agentJournalSubmissionKey('m2')
    expect(keys.omitted.has(itemId)).toBe(false)
    expect(keys.providerKey(itemId)).toBe(itemId)
  })
})

describe('a restart cut of a turn that took steers', () => {
  it('still offers the cut turn, until the person sends something it never took', () => {
    // A Codex turn with follow-ups steered in mid-turn is one piece of work: a crash cuts it whole.
    const chat = journal()
    chat.send('m1')
    chat.openTurn('t1', 'm1')
    chat.send('m2')
    chat.acceptSteer('m2', 't1')
    chat.send('m3')
    chat.acceptSteer('m3', 't1')
    expect(chat.movedOn()).toBe(false)
    chat.send('m4')
    expect(chat.movedOn()).toBe(true)
  })
})
