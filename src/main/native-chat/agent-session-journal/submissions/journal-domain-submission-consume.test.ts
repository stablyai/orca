import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { queuedBefore } from '../queued-messages/queued-message-pause'
import {
  answerJournalMail,
  journalMailSenderKey,
  type JournalMailCustody
} from '../writing/journal-writer-host-facts'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'

it('keeps a delayed steer out of a replacement turn and releases it when idle', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,payload_json)
      VALUES('chat','epoch','follow-up',1,'waiting',1,?)`).run(
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'steer',
        steerIntoTurnItemId: 'person',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Follow up' }] }
      })
    )
    const next = (activeTurnItemId?: string) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          automatic: true,
          steer: activeTurnItemId !== undefined,
          activeTurnItemId
        }
      )
    expect(next('person')).toMatchObject({ card: { messageId: 'follow-up' } })
    expect(next('automation')).toEqual({ kind: 'selected', card: null })
    expect(next()).toMatchObject({ card: { messageId: 'follow-up' } })
  } finally {
    db.close()
  }
})

it('asks once for Tasks whose records cannot be read, and still sends the person card behind them', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const task = (dispatchId: string): AgentMessageSource => ({
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run', taskId: 'task', dispatchId }
    })
    const card = (messageId: string, position: number, from?: AgentMessageSource) =>
      insert.run(
        messageId,
        position,
        JSON.stringify({ holdReason: null, deliveryMode: 'queue', body: { text: messageId, from } })
      )
    card('task-1', 1, task('d1'))
    card('task-2', 2, task('d2'))
    const next = (mail?: [string, 'unavailable'][]) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        { reopenFloor: null, now: 0, steer: false, automatic: true, mail }
      )
    expect(next()).toEqual({ kind: 'needs-custody', source: task('d1') })
    const unreadable: [string, 'unavailable'][] = [
      [journalMailSenderKey(task('d1')), 'unavailable']
    ]
    expect(next(unreadable)).toEqual({ kind: 'selected', card: null })
    card('person', 3)
    expect(next(unreadable)).toMatchObject({ card: { messageId: 'person' } })
  } finally {
    db.close()
  }
})

it('sends a person card past mail waiting for another agent, but not past their own waiting pick', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const mail: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'home', dispatchId: null, messages: [] }
    }
    const card = (
      messageId: string,
      position: number,
      { from, agent }: { from?: AgentMessageSource; agent?: string }
    ) =>
      insert.run(
        messageId,
        position,
        JSON.stringify({
          holdReason: null,
          deliveryMode: 'queue',
          targetSelection: agent && { agent },
          body: { text: messageId, from }
        })
      )
    const next = () =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          steer: false,
          automatic: true,
          mail: [[journalMailSenderKey(mail), 'owed']],
          picks: { owner: 'codex', owes: true }
        }
      )
    card('claude-mail', 2, { from: mail, agent: 'claude' })
    card('person', 3, {})
    card('later-mail', 4, { from: mail })
    expect(next()).toMatchObject({ card: { messageId: 'person' } })
    card('claude-person', 1, { agent: 'claude' })
    expect(next()).toMatchObject({ card: { messageId: 'later-mail' } })
  } finally {
    db.close()
  }
})

it('hands later owed mail over while an earlier mail card stays unavailable', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const mail = (messageId: string): AgentMessageSource => ({
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:r1',
        dispatchId: null,
        messages: [{ messageId, runId: 'r1', from: 'peer' }]
      }
    })
    const card = (messageId: string, position: number, from?: AgentMessageSource) =>
      insert.run(
        messageId,
        position,
        JSON.stringify({ holdReason: null, deliveryMode: 'queue', body: { text: messageId, from } })
      )
    const first = mail('m1')
    const later = mail('m2')
    card('held', 1, first)
    card('later', 2, later)
    const next = (answers?: JournalMailCustody) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        { reopenFloor: null, now: 0, steer: false, automatic: true, mail: answers }
      )
    expect(next()).toEqual({ kind: 'needs-custody', source: first })
    expect(next([[journalMailSenderKey(first), 'unavailable']])).toEqual({
      kind: 'needs-custody',
      source: later
    })
    expect(
      next([
        [journalMailSenderKey(first), 'unavailable'],
        [journalMailSenderKey(later), 'owed']
      ])
    ).toMatchObject({ card: { messageId: 'later' }, owed: 'owed' })

    card('also-held', 3, mail('m3'))
    card('ready', 4, mail('m4'))
    card('person', 5)
    const held = answerJournalMail([first, later], () => 'unavailable')
    const query = next(held)
    if (query.kind !== 'needs-custody') {
      throw new Error('Mail before the person still needs a custody decision')
    }
    const answers = answerJournalMail(query.source, ({ orchestration }) =>
      orchestration?.message === 'mail-notice' && orchestration.messages[0]?.messageId === 'm4'
        ? 'owed'
        : 'unavailable'
    )
    expect(next([...held, ...answers])).toMatchObject({
      card: { messageId: 'ready' },
      owed: 'owed'
    })
  } finally {
    db.close()
  }
})

it('keeps later mail behind a queued personal follow-up at a model-step boundary after held mail', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const mail = (messageId: string): AgentMessageSource => ({
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:r1',
        dispatchId: null,
        messages: [{ messageId, runId: 'r1', from: 'peer', urgent: true }]
      }
    })
    const card = (messageId: string, position: number, from?: AgentMessageSource) =>
      insert.run(
        messageId,
        position,
        JSON.stringify({ holdReason: null, deliveryMode: 'queue', body: { text: messageId, from } })
      )
    const m1 = mail('m1')
    const m2 = mail('m2')
    const m3 = mail('m3')
    const escalation = mail('m4')
    card('held-1', 1, m1)
    card('held-2', 2, m2)
    card('held-3', 3, m3)
    card('person', 4)
    card('escalation', 5, escalation)

    const pick = (queueBoundary: 'hold' | 'drain', answers: JournalMailCustody) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          steer: true,
          automatic: true,
          mailJoinsTurn: true,
          queueBoundary,
          mail: answers
        }
      )

    const partial = answerJournalMail([m1, m2], () => 'unavailable')
    expect(pick('hold', partial)).toEqual({ kind: 'needs-custody', source: [m3] })
    expect(pick('drain', partial)).toEqual({ kind: 'needs-custody', source: [m3] })

    const allHeld = [
      ...answerJournalMail([m1, m2, m3], () => 'unavailable'),
      [journalMailSenderKey(escalation), 'owed'] as const
    ]
    expect(pick('hold', allHeld)).toEqual({ kind: 'selected', card: null })
    expect(pick('drain', allHeld)).toEqual({ kind: 'selected', card: null })
  } finally {
    db.close()
  }
})

it('keeps a stored card whose orchestration kind a newer build wrote behind a released failure', () => {
  const held = (message: string) =>
    queuedBefore(
      { reason: 'failed', since: null, orchestrationRuns: true },
      JSON.parse(
        `{"state":"waiting","holdReason":null,"queuedAt":null,
          "body":{"from":{"kind":"agent","senders":[],"orchestration":{"message":"${message}"}}}}`
      )
    )
  expect(['mail-notice', 'task', 'future-kind'].map(held)).toEqual([false, false, true])
})
