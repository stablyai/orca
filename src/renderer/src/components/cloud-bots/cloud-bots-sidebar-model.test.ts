import { describe, expect, it } from 'vitest'
import { BotSummary } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { cloudBotSidebarRows } from './cloud-bots-sidebar-model'

const bot = (botId: string, name: string, patch: Record<string, unknown> = {}) =>
  BotSummary.parse({
    botId,
    name,
    state: 'enabled',
    activePolicyRev: 1,
    createdByUserId: 'user_1',
    createdAt: 1,
    updatedAt: 1,
    me: { capabilities: ['ask'] },
    ...patch
  })
const A = 'cb_00000000000000000000000a'
const B = 'cb_00000000000000000000000b'
const C = 'cb_00000000000000000000000c'

const need = (botId: string) =>
  NeedsYouItem.parse({ kind: 'question', botId, title: 'Which base?', createdAt: 1, actions: [] })

describe('cloud bot sidebar rows', () => {
  it('orders by name and counts each bot’s Needs you', () => {
    const rows = cloudBotSidebarRows(
      [bot(B, 'Docs bot'), bot(A, 'Triage'), bot(C, 'api fixer')],
      [need(A), need(A), need(C)],
      []
    )
    expect(rows.map((row) => [row.name, row.needsYou])).toEqual([
      ['api fixer', 1],
      ['Docs bot', 0],
      ['Triage', 2]
    ])
  })

  it('marks a bot working only while a run of its own is busy, not waiting on people', () => {
    const rows = cloudBotSidebarRows(
      [bot(A, 'A'), bot(B, 'B'), bot(C, 'C')],
      [],
      [
        { botId: A, phase: 'working' },
        { botId: B, phase: 'waiting_review' },
        { botId: C, phase: 'finished' }
      ]
    )
    expect(rows.map((row) => row.working)).toEqual([true, false, false])
  })

  it('keeps a paused bot with its reason, reads unknown states as off, and drops deleted ones', () => {
    const rows = cloudBotSidebarRows(
      [
        bot(A, 'A', { state: 'paused', pauseReason: 'setup_required' }),
        bot(B, 'B', { state: 'something_new' }),
        bot(C, 'C', { state: 'deleted' })
      ],
      [],
      []
    )
    expect(rows.map((row) => [row.status, row.pauseReason])).toEqual([
      ['paused', 'setup_required'],
      ['off', null]
    ])
  })
})
