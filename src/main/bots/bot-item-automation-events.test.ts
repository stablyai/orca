import { describe, expect, it } from 'vitest'
import type { AutomationEventTrigger } from '../../shared/automation-event-triggers'
import { connectorTriggers } from '../connector-cloud/connector-triggers'
import { botItemAutomationStarts } from './bot-item-automation-events'
import type { BotItemEventRecord } from './bot-items-schema'

const bots = [
  { id: 'b-ops', name: 'Ops' },
  { id: 'b-watch', name: 'Watcher' }
]
const item = {
  uid: 'u1',
  number: 12,
  title: 'Ship the release',
  owner: { botId: 'b-ops', name: 'Ops' },
  question: { eventId: 'e8', text: 'Merge now or wait for QA?' }
}
const actor = { kind: 'bot' as const, botId: 'b-ops', chatId: 'ops-chat' }
// A second ask while already Needs you moves needs_you to needs_you.
const ask: BotItemEventRecord[] = [
  {
    id: 7,
    itemUid: 'u1',
    kind: 'commented',
    actor,
    data: { text: 'Merge now or wait for QA?' },
    createdAt: 100
  },
  {
    id: 8,
    itemUid: 'u1',
    kind: 'status',
    actor,
    data: { from: 'needs_you', to: 'needs_you' },
    createdAt: 100
  }
]

function automation(id: string, on: AutomationEventTrigger[]) {
  return {
    id,
    enabled: true,
    bot: { botId: 'b-watch', runsIn: 'new' as const, resultsTo: 'chat' as const },
    on
  }
}

describe('item rules', () => {
  it('starts a needs_you rule on a new ask, only for the bots it names', () => {
    const starts = botItemAutomationStarts({
      automations: [
        automation('a-ask', [{ id: 'r1', source: 'item', event: 'needs_you', bots: ['ops'] }]),
        automation('a-other', [{ id: 'r3', source: 'item', event: 'needs_you', bots: ['b-x'] }])
      ],
      bots,
      item,
      write: ask,
      writerChats: ['ops-chat'],
      runChats: () => [],
      chatRoot: (chat) => chat
    })
    expect(starts).toEqual([
      {
        automationId: 'a-ask',
        event: expect.objectContaining({
          triggerId: 'r1',
          source: 'item',
          event: 'needs_you',
          key: 'item:u1:8',
          subject: 'item:u1',
          text: 'Merge now or wait for QA?',
          url: 'orca://bot/b-ops?botItem=12',
          item: { number: 12, bot: 'Ops' }
        })
      }
    ])
  })

  it("never starts an automation on a write from one of its own runs, or on the owner's own change", () => {
    const rules = [automation('a-ask', [{ id: 'r1', source: 'item', event: 'needs_you' }])]
    const fromItsRun = botItemAutomationStarts({
      automations: rules,
      bots,
      item,
      write: ask,
      // The run went to run-2, a /clear successor of run-1; the ask comes from a later run-3.
      writerChats: ['run-3', 'run-1'],
      runChats: (id) => (id === 'a-ask' ? ['run-2'] : []),
      chatRoot: (chat) => (chat.startsWith('run-') ? 'run-1' : chat)
    })
    const byOwner = botItemAutomationStarts({
      automations: rules,
      bots,
      item,
      write: ask.map((record) => ({ ...record, actor: { kind: 'owner' as const } })),
      writerChats: [],
      runChats: () => [],
      chatRoot: (chat) => chat
    })
    expect([...fromItsRun, ...byOwner]).toEqual([])
  })

  it('never sends an item rule to Orca Cloud', () => {
    const rules = connectorTriggers([
      {
        ...automation('a-ask', [
          { id: 'r1', source: 'item', event: 'needs_you' },
          { id: 'r2', source: 'slack', event: 'mentioned' }
        ]),
        missedRunGraceMinutes: 0
      }
    ])
    expect(rules.map((rule) => rule.id)).toEqual(['r2'])
  })
})
