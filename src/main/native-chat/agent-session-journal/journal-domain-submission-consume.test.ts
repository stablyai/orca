import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import { journalMailSenderKey } from './journal-writer-host-facts'
import { queuedBefore } from './queued-messages/queued-message-pause'

// Past a waiting pick a corrupt card reads as no sender and waits, on the first page or a later one,
// as the journal's other guarded payload filters read it; ahead of the pick the decoder refuses it.
it.each([1, 70])('holds a corrupt card %i places past a waiting pick', (gap) => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')`
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const card = (index: number, targetSelection?: { agent: string }) => {
      const messageId = `m${String(index).padStart(5, '0')}`
      const payload = {
        messageId,
        state: 'waiting',
        position: index,
        holdReason: null,
        deliveryMode: 'queue',
        body: { text: `card ${index}` },
        ...(targetSelection ? { targetSelection } : {})
      }
      insert.run(messageId, index, JSON.stringify(payload))
    }
    card(0, { agent: 'codex' })
    for (let index = 1; index < gap; index++) {
      card(index)
    }
    insert.run('corrupt', gap, '{')
    const next = () =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          steer: false,
          automatic: true,
          picks: { owner: 'claude', owes: true }
        }
      )
    expect(next()).toEqual({ kind: 'selected', card: null })
    insert.run('corrupt-head', -1, '{')
    expect(next).toThrow(SyntaxError)
  } finally {
    db.close()
  }
})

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

it('selects queued user cards at a model-step boundary in order and holds mail only behind boundary-drainable cards', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const mailSource: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'worker', dispatchId: null, messages: [] }
    }
    const mailCustody: readonly (readonly [string, 'owed'])[] = [
      [journalMailSenderKey(mailSource), 'owed']
    ]
    const next = (
      queueBoundary?: 'drain' | 'hold',
      extra?: {
        activeTurnItemId?: string
        mailOnly?: boolean
        picks?: { owner: string; owes?: boolean }
      }
    ) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          automatic: true,
          steer: true,
          mail: mailCustody,
          ...(queueBoundary ? { queueBoundary } : {}),
          ...extra
        }
      )

    insert.run(
      'queued-user',
      0,
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'queue',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Follow up' }] }
      })
    )
    insert.run(
      'later-mail',
      1,
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'queue',
        body: {
          kind: 'message',
          role: 'user',
          from: mailSource,
          blocks: [{ type: 'text', text: 'Worker done' }]
        }
      })
    )
    // Without a queue boundary, mail still joins; under 'hold', later mail waits behind the user card.
    expect(next(undefined)).toMatchObject({ card: { messageId: 'later-mail' } })
    expect(next('hold')).toEqual({ kind: 'selected', card: null })
    // Under mailOnly, the user card is ineligible and does not block mail.
    expect(next('drain', { mailOnly: true })).toMatchObject({ card: { messageId: 'later-mail' } })
    // At the settled boundary, the older user card drains first.
    expect(next('drain')).toMatchObject({ card: { messageId: 'queued-user' } })

    // A queued slash command ahead of the user card blocks the user card at the boundary,
    // and neither the command nor the user card behind it stalls worker mail.
    insert.run(
      'cmd',
      -1,
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'queue',
        body: {
          kind: 'message',
          role: 'user',
          command: { name: 'compact' },
          blocks: [{ type: 'text', text: '/compact' }]
        }
      })
    )
    expect(next('drain')).toMatchObject({ card: { messageId: 'later-mail' } })

    // A mismatched steerIntoTurnItemId or cross-agent pick likewise barriers later user
    // cards without stalling worker mail.
    db.prepare("DELETE FROM journal_queue_cards WHERE message_id = 'cmd'").run()
    insert.run(
      'other-turn-steer',
      -1,
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'steer',
        steerIntoTurnItemId: 'turn-1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Old steer' }] }
      })
    )
    expect(next('drain', { activeTurnItemId: 'turn-2' })).toMatchObject({
      card: { messageId: 'later-mail' }
    })

    db.prepare("DELETE FROM journal_queue_cards WHERE message_id = 'other-turn-steer'").run()
    insert.run(
      'cross-agent',
      -1,
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'queue',
        targetSelection: { agent: 'codex' },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Switch to codex' }]
        }
      })
    )
    expect(next('drain', { picks: { owner: 'antigravity', owes: true } })).toMatchObject({
      card: { messageId: 'later-mail' }
    })
  } finally {
    db.close()
  }
})

it('keeps queued tasks and unattended/automation turns as queue barriers at model-step boundaries without stalling mail', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat','workspace','epoch')"
    ).run()
    const insert = db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,
      state,position,payload_json) VALUES('chat','epoch',?,1,'waiting',?,?)`)
    const mailSource: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'worker', dispatchId: null, messages: [] }
    }
    const taskSource: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run-1', taskId: 'task-1', dispatchId: 'disp-1' }
    }
    const mailCustody: readonly (readonly [string, 'owed'])[] = [
      [journalMailSenderKey(mailSource), 'owed'],
      [journalMailSenderKey(taskSource), 'owed']
    ]
    const next = (queueBoundary?: 'drain' | 'hold', steer = true) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          automatic: true,
          steer,
          mail: mailCustody,
          ...(queueBoundary ? { queueBoundary } : {})
        }
      )

    const cases: readonly { name: string; payload: Record<string, unknown> }[] = [
      {
        name: 'task',
        payload: {
          holdReason: null,
          deliveryMode: 'queue',
          body: {
            kind: 'message',
            role: 'user',
            from: taskSource,
            blocks: [{ type: 'text', text: 'Assigned task' }]
          }
        }
      },
      {
        name: 'unattended',
        payload: {
          holdReason: null,
          deliveryMode: 'queue',
          unattended: true,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Reused run' }] }
        }
      },
      {
        name: 'automation-run',
        payload: {
          holdReason: null,
          deliveryMode: 'queue',
          unattended: false,
          body: {
            kind: 'message',
            role: 'user',
            origin: 'automation-run',
            blocks: [{ type: 'text', text: 'Scheduled bot run' }]
          }
        }
      }
    ]

    for (const entry of cases) {
      db.prepare('DELETE FROM journal_queue_cards').run()
      insert.run(entry.name, 0, JSON.stringify(entry.payload))
      expect(next('drain'), entry.name).toEqual({ kind: 'selected', card: null })
      expect(next(undefined, false), entry.name).toMatchObject({ card: { messageId: entry.name } })

      insert.run(
        'later-user',
        1,
        JSON.stringify({
          holdReason: null,
          deliveryMode: 'queue',
          unattended: false,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Follow up' }] }
        })
      )
      expect(next('drain'), `${entry.name} barriers later user`).toEqual({
        kind: 'selected',
        card: null
      })

      insert.run(
        'later-mail',
        2,
        JSON.stringify({
          holdReason: null,
          deliveryMode: 'queue',
          unattended: true,
          body: {
            kind: 'message',
            role: 'user',
            from: mailSource,
            blocks: [{ type: 'text', text: 'Worker mail' }]
          }
        })
      )
      expect(next('hold'), `${entry.name} does not stall mail under hold`).toMatchObject({
        card: { messageId: 'later-mail' }
      })
      expect(next('drain'), `${entry.name} does not stall mail under drain`).toMatchObject({
        card: { messageId: 'later-mail' }
      })
    }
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
