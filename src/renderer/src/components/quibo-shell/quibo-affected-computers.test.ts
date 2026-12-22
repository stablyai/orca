import { describe, expect, it } from 'vitest'
import { computersToRefresh } from './quibo-affected-computers'

function holder(id: string, ticketIds: string[], approvals: { id: string; ticketId: string }[]) {
  return {
    computer: { id },
    snapshot: {
      tickets: ticketIds.map((ticketId) => ({ id: ticketId })),
      approvals
    },
    otherOrgSnapshots: []
  }
}

describe('computersToRefresh', () => {
  const fleet = [
    holder('local', ['t1', 't2'], [{ id: 'a1', ticketId: 't1' }]),
    holder('mini', ['t1'], []),
    holder('studio', [], [{ id: 'a1', ticketId: 't1' }]),
    holder('other', ['t9'], [{ id: 'a9', ticketId: 't9' }]),
    { computer: { id: 'empty' }, snapshot: null, otherOrgSnapshots: [] }
  ]

  it('picks the source once and every other computer showing the ticket or its approval', () => {
    const item = { computerId: 'mini', ticketId: 't1', approvalId: 'a1' }
    expect(computersToRefresh(item, fleet)).toEqual(['mini', 'local', 'studio'])
  })

  it('still finds copies of a launched ticket, which has no approval id', () => {
    expect(computersToRefresh({ computerId: 'local', ticketId: 't1' }, fleet)).toEqual([
      'local',
      'mini',
      'studio'
    ])
    expect(computersToRefresh({ computerId: 'local', ticketId: 't2' }, fleet)).toEqual(['local'])
  })

  it('finds an item that a computer only shows under another organisation', () => {
    const elsewhere = holder('server', ['t2'], [])
    const server = { ...elsewhere, snapshot: null, otherOrgSnapshots: [elsewhere.snapshot] }
    expect(computersToRefresh({ computerId: 'local', ticketId: 't2' }, [...fleet, server])).toEqual(
      ['local', 'server']
    )
  })

  it('refreshes the source even when its snapshot no longer holds the item', () => {
    expect(computersToRefresh({ computerId: 'empty', ticketId: 'gone' }, fleet)).toEqual(['empty'])
  })
})
