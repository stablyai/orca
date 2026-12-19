import { expect, it } from 'vitest'
import { agentSessionCompactionRow } from '../../../../shared/agent-session/conversation-context/agent-session-compaction'
import { journalItemRevisionValue } from './journal-item-fold'

it('retains the previous summary until the same divider receives a new one', () => {
  const row = {
    itemId: 'divider',
    sequence: 1,
    revision: 1,
    observedAt: 1,
    body: agentSessionCompactionRow(55000, undefined, 'Retain this.')
  }
  const revised = journalItemRevisionValue(row, {
    ...row,
    revision: 2,
    body: agentSessionCompactionRow(55000, 4800)
  })
  expect(revised.body).toMatchObject({
    compaction: { tokensBefore: 55000, tokensAfter: 4800, summary: 'Retain this.' }
  })
  const newer = journalItemRevisionValue(revised, {
    ...row,
    revision: 3,
    body: agentSessionCompactionRow(55000, 4800, 'Updated.')
  })
  expect(newer.body).toMatchObject({ compaction: { summary: 'Updated.' } })
})
