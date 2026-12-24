import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { webhookRuleId } from '../../../../../../src/shared/connector-webhook-contract'
import { mobileBotStampRole, type MobileBotRowRole } from './mobile-bot-update-groups'
import { mobileBotUpdateStamps } from './mobile-bot-update-stamps'

const MINUTE = 60_000

function stamps(rows: [role: MobileBotRowRole, minute: number][]) {
  const messages = rows.map(([, minute], index): NativeChatMessage => ({
    id: `r${index}`,
    role: 'system',
    source: 'transcript',
    timestamp: minute * MINUTE,
    blocks: []
  }))
  const found = mobileBotUpdateStamps(
    messages,
    (row) => rows[messages.indexOf(row)]![0],
    () => false
  )
  return [...found].map(([id, { from, to }]) => [id, from / MINUTE, to / MINUTE])
}

it('puts one time over the first drawn update of a run, covering all of it', () => {
  // Out of clock order, past a hidden row, and only as far as the row that ends the run.
  expect(
    stamps([
      ['kept', 0],
      ['hidden', 5],
      ['update', 20],
      ['hidden', 21],
      ['update', 60],
      ['update', 40],
      ['kept', 61],
      ['update', 62]
    ])
  ).toEqual([['r2', 20, 60]])
  expect(
    stamps([
      ['hidden', 0],
      ['update', 1]
    ])
  ).toEqual([['r1', 1, 1]])
})

it("times a webhook's setup card as an update, unless a worker's receipt sits under it", () => {
  const row = (id: string, minute: number, fields: Partial<NativeChatMessage>) =>
    ({
      id,
      role: 'system',
      source: 'transcript',
      timestamp: minute * MINUTE,
      blocks: [],
      ...fields
    }) satisfies NativeChatMessage
  const said = row('said', 0, { role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] })
  const update = (id: string, minute: number) => row(id, minute, { agentStart: true })
  const card = row('card', 20, {
    automationSaved: {
      change: 'created',
      automation: {
        id: 'hooked',
        name: 'Failed payment follow-up',
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: '',
        on: [{ id: webhookRuleId('wh_CreatedCreatedCr'), source: 'webhook', event: 'call' }],
        workspaceId: null
      }
    }
  })
  const found = (rows: NativeChatMessage[], receipts: ReadonlyMap<string, unknown> | null = null) =>
    [
      ...mobileBotUpdateStamps(
        rows,
        (each) => mobileBotStampRole(each, receipts, undefined),
        () => false
      )
    ].map(([id, { from, to }]) => [id, from / MINUTE, to / MINUTE])

  expect(found([said, card])).toEqual([['card', 20, 20]])
  expect(found([said, card, update('late', 30)])).toEqual([['card', 20, 30]])
  expect(found([said, update('early', 16), card, update('late', 30)])).toEqual([['early', 16, 30]])
  expect(found([said, card, update('late', 30)], new Map([['card', {}]]))).toEqual([])
})
