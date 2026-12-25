import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileBotRowRole } from './mobile-bot-update-groups'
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
