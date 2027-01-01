import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { applyJournalDomainSubmission } from '../journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../dispatch/journal-domain-dispatch'
import { applyJournalDomainDispatchCommand } from '../dispatch/journal-domain-dispatch-command'
import { applyJournalDomainControlCommand } from '../writing/journal-domain-control-command'
import type { JournalWriterOperation } from '../writing/journal-writer-command'
import {
  readJournalDomainSubmissionAttempt,
  type JournalDomainSubmissionFacts
} from '../submissions/journal-domain-submission-records'
import type { ResolveDispatchInput } from '../journal-store-contracts'
import { insertJournalDomainQueueRow, journalDomainQueueRow } from '../journal-domain-queue-rows'

const target = { sessionId: 'chat', epoch: 'epoch' }
const now = 1_800_000_000_000
const cleanups: (() => void)[] = []
type Submission = Extract<JournalWriterOperation, { kind: 'submission' }>
const message = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

function fixture(agent: 'codex' | 'gajae-code' = 'codex') {
  const directory = mkdtempSync(join(tmpdir(), 'orca-domain-card-order-'))
  const db = new Database(join(directory, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',10,1)`).run()
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const facts: JournalDomainSubmissionFacts = {
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent,
      providerHandle: agent === 'codex' ? codexProviderHandle('thread') : null
    }
  }
  const transaction = <T>(run: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = run()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return {
    db,
    transaction,
    admit: (
      id: string,
      fields: Partial<Submission['input']> = {},
      consume?: Submission['consume']
    ) => {
      const body = fields.body ?? message(id)
      return transaction(() =>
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
              handoverRecorded: true,
              ...fields
            },
            ...(consume ? { consume } : {})
          },
          facts,
          now
        )
      )
    },
    dispatch: (input: ResolveDispatchInput) =>
      transaction(() =>
        applyJournalDomainDispatch(db, target, { kind: 'dispatch', input }, now + 10)
      ),
    seed: (id: string, body: AgentJournalMessageItem) =>
      insertJournalDomainQueueRow(db, target, {
        messageId: id,
        body,
        position: 3,
        fingerprint: agentSessionSendBodyFingerprint('chat', body),
        state: 'waiting',
        holdReason: null,
        returnedReason: null,
        returnedRejection: null,
        consumedAs: null,
        queuedAt: { epoch: 'epoch', sequence: 1 }
      }),
    card: (id: string) => journalDomainQueueRow(db, target, id)?.card
  }
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

it('keeps two direct sends recovered by normal close in admission order ahead of an existing queue', () => {
  const f = fixture()
  f.seed('queued', message('queued'))
  const rejected = agentSessionFailureWords(
    agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
    { surface: 'rejection' }
  )
  const recoverDirect = (id: string) => {
    f.admit(id)
    f.dispatch({
      clientMessageId: id,
      state: 'pending',
      turnScope: { kind: 'thread' },
      fence: 1
    })
    f.transaction(() =>
      applyJournalDomainDispatch(
        f.db,
        target,
        {
          kind: 'late-dispatch',
          input: {
            clientMessageId: id,
            fence: 1,
            state: 'rejected',
            unrun: true,
            requeueUnrun: true,
            ...rejected
          }
        },
        now + 40
      )
    )
  }
  recoverDirect('first')
  recoverDirect('second')
  const order = f.db
    .prepare(
      "SELECT message_id FROM journal_queue_cards WHERE state='waiting' ORDER BY position,message_id"
    )
    .all()
    .map((row) => row.message_id)
  expect(order).toEqual(['first', 'second', 'queued'])
})

it('returns a Stop-taken-back personal Gajae Code card claimed automatically with host origin', () => {
  const f = fixture('gajae-code')
  const body = message('auto claimed')
  f.seed('auto-card', body)
  f.admit('auto-attempt', { body, origin: 'host' }, { messageId: 'auto-card', expect: 'waiting' })
  f.db
    .prepare(
      `UPDATE journal_submission_attempts
       SET facts_json=json_set(facts_json,'$.admission.providerHandle',
         json('{"kind":"opaque","agent":"gajae-code","value":"gjc-1"}'))
       WHERE message_id='auto-attempt'`
    )
    .run()
  f.transaction(() =>
    applyJournalDomainControlCommand(
      f.db,
      target,
      { kind: 'stop-accept', event: { reason: 'user-stop' }, fence: 1, liveTurnId: null },
      {},
      now + 30
    )
  )
  expect(f.card('auto-card')).toMatchObject({
    state: 'returned',
    holdReason: null,
    consumedAs: null
  })
})

it.each([
  ['gajae-code', 'returned'],
  ['codex', 'waiting']
] as const)(
  'settles a claimed card a Stop took back by the agent that prepared it (%s), not the one that admitted it',
  (provider, state) => {
    const f = fixture(provider === 'codex' ? 'gajae-code' : 'codex')
    const body = message('switched draft')
    const thread = { kind: 'thread' } as const
    f.seed('card', body)
    f.admit('attempt', { body }, { messageId: 'card', expect: 'waiting' })
    const handover = (input: Extract<JournalWriterOperation, { kind: 'handover' }>['input']) =>
      f.transaction(() =>
        applyJournalDomainDispatchCommand(f.db, target, { kind: 'handover', input }, now + 10)
      )
    const send = { clientMessageId: 'attempt', fence: 1, turnScope: thread }
    handover({ ...send, body, provider })
    const { acceptedSequence } = readJournalDomainSubmissionAttempt(
      f.db,
      target,
      'attempt'
    )!.submission
    const claim = { ...send, acceptedSequence, carries: [], handedOverAt: now + 10, renew: false }
    expect(handover(claim).value).toBe(true)
    f.transaction(() =>
      applyJournalDomainControlCommand(
        f.db,
        target,
        { kind: 'stop', event: { reason: 'user-stop' }, fence: 1 },
        {},
        now + 30
      )
    )
    f.dispatch({
      clientMessageId: 'attempt',
      fence: 1,
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    })
    expect(f.card('card')).toMatchObject({ state, consumedAs: null })
  }
)

it('returns a Stop-rejected Gajae Code card even when the provider handle is not yet proved', () => {
  const f = fixture('gajae-code')
  f.seed('stopped-card', message('stopped draft'))
  f.admit(
    'stopped-attempt',
    { body: message('stopped draft') },
    { messageId: 'stopped-card', expect: 'waiting' }
  )
  f.dispatch({
    clientMessageId: 'stopped-attempt',
    state: 'pending',
    turnScope: { kind: 'thread' },
    fence: 1
  })
  f.transaction(() =>
    applyJournalDomainControlCommand(
      f.db,
      target,
      { kind: 'stop', event: { reason: 'user-stop' }, fence: 1 },
      {},
      now + 30
    )
  )
  const rejected = agentSessionFailureWords(
    agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
    { surface: 'rejection' }
  )
  f.transaction(() =>
    applyJournalDomainDispatch(
      f.db,
      target,
      {
        kind: 'late-dispatch',
        input: {
          clientMessageId: 'stopped-attempt',
          fence: 1,
          state: 'rejected',
          unrun: true,
          ...rejected
        }
      },
      now + 40
    )
  )
  expect(f.card('stopped-card')).toMatchObject({
    state: 'returned',
    holdReason: null,
    consumedAs: null,
    returnedRejection: { kind: 'cancelled', neverReachedAgent: true }
  })

  // A direct send stopped by user-stop must not become a waiting card even if close sets requeueUnrun.
  f.admit('stopped-direct', { body: message('direct stopped') })
  f.dispatch({
    clientMessageId: 'stopped-direct',
    state: 'pending',
    turnScope: { kind: 'thread' },
    fence: 1
  })
  f.transaction(() =>
    applyJournalDomainControlCommand(
      f.db,
      target,
      { kind: 'stop', event: { reason: 'user-stop' }, fence: 1 },
      {},
      now + 50
    )
  )
  f.transaction(() =>
    applyJournalDomainDispatch(
      f.db,
      target,
      {
        kind: 'late-dispatch',
        input: {
          clientMessageId: 'stopped-direct',
          fence: 1,
          state: 'rejected',
          unrun: true,
          requeueUnrun: true,
          ...rejected
        }
      },
      now + 60
    )
  )
  expect(f.card('stopped-direct')).toBeUndefined()
})
