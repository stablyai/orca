import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import { journalMailSenderKey } from '../writing/journal-writer-host-facts'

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

const AUTOMATION_RUN = {
  runId: 'run-1',
  automation: {
    id: 'automation-1',
    name: 'Morning check',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 0,
    dtstart: 0,
    rrule: '',
    workspaceId: null
  },
  trigger: 'scheduled',
  instructionsLength: 17
}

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
      [journalMailSenderKey(mailSource), 'owed']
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
            automationRun: AUTOMATION_RUN,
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

it('drains queued turn-sharing automation runs at model-step boundaries in order and keeps later mail behind them', () => {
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
      [journalMailSenderKey(mailSource), 'owed']
    ]
    const next = (
      queueBoundary?: 'drain' | 'hold',
      extra?: { mailOnly?: boolean; steer?: boolean }
    ) =>
      nextJournalDomainQueueCard(
        db,
        { sessionId: 'chat', epoch: 'epoch' },
        {
          reopenFloor: null,
          now: 0,
          automatic: true,
          steer: extra?.steer ?? true,
          mail: mailCustody,
          ...(queueBoundary ? { queueBoundary } : {}),
          ...(extra?.mailOnly ? { mailOnly: true } : {})
        }
      )

    for (const unattended of [true, false]) {
      db.prepare('DELETE FROM journal_queue_cards').run()
      insert.run(
        'automation-run',
        0,
        JSON.stringify({
          holdReason: null,
          deliveryMode: 'queue',
          unattended,
          body: {
            kind: 'message',
            role: 'user',
            origin: 'automation-run',
            automationRun: { ...AUTOMATION_RUN, sharesTurn: true },
            blocks: [{ type: 'text', text: 'Scheduled bot run' }]
          }
        })
      )
      insert.run(
        'later-mail',
        1,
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
      expect(next(undefined), `unattended=${unattended} without boundary`).toMatchObject({
        card: { messageId: 'later-mail' }
      })
      expect(next('hold'), `unattended=${unattended} under hold`).toEqual({
        kind: 'selected',
        card: null
      })
      expect(next('drain'), `unattended=${unattended} under drain`).toMatchObject({
        card: { messageId: 'automation-run' }
      })
      expect(
        next('drain', { mailOnly: true }),
        `unattended=${unattended} under mailOnly`
      ).toMatchObject({ card: { messageId: 'later-mail' } })

      // Still blocked behind earlier command, task, or non-automation unattended barriers.
      const barriers: readonly { id: string; payload: Record<string, unknown> }[] = [
        {
          id: 'cmd',
          payload: {
            holdReason: null,
            deliveryMode: 'queue',
            body: {
              kind: 'message',
              role: 'user',
              command: { name: 'compact' },
              blocks: [{ type: 'text', text: '/compact' }]
            }
          }
        },
        {
          id: 'task',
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
          id: 'reused-run',
          payload: {
            holdReason: null,
            deliveryMode: 'queue',
            unattended: true,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Reused run' }] }
          }
        }
      ]
      for (const barrier of barriers) {
        insert.run(barrier.id, -1, JSON.stringify(barrier.payload))
        expect(next('drain'), `unattended=${unattended} behind ${barrier.id}`).toMatchObject({
          card: { messageId: 'later-mail' }
        })
        db.prepare('DELETE FROM journal_queue_cards WHERE message_id = ?').run(barrier.id)
      }
    }

    // An automation-run card carrying body.from is never boundary-eligible.
    db.prepare('DELETE FROM journal_queue_cards').run()
    insert.run(
      'automation-with-from',
      0,
      JSON.stringify({
        holdReason: null,
        deliveryMode: 'queue',
        unattended: true,
        body: {
          kind: 'message',
          role: 'user',
          origin: 'automation-run',
          automationRun: { ...AUTOMATION_RUN, sharesTurn: true },
          from: taskSource,
          blocks: [{ type: 'text', text: 'Task-attributed automation' }]
        }
      })
    )
    expect(next('drain')).toEqual({ kind: 'selected', card: null })
  } finally {
    db.close()
  }
})
