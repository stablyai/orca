// Whose words opened a turn, for the owner's first run on a shared agent: a teammate's words, typed
// on their own device, never count as the owner's.
import { expect, it } from 'vitest'
import type { AgentJournalTypedBy } from '../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import { ownerOpened } from './bot-turn-rows'

function turnOpenedBy(typedBy: AgentJournalTypedBy, shares: Bot['shares'] = undefined): boolean {
  const items: AgentJournalRenderItem[] = [
    {
      itemId: 'u1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'user', blocks: [], typedBy }
    },
    {
      itemId: 't1',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: { kind: 'turn', turnId: 'p1', state: 'completed', userItemId: 'u1' }
    }
  ]
  return ownerOpened({ items, openerIds: new Map() }, 'p1', { shares })
}

it('counts the owner’s words, at the host or on a device it could not compare, and never a teammate’s', () => {
  const device = { by: 'device' as const, deviceId: 'd1', accountId: 'a1', account: 'x' }
  expect(turnOpenedBy({ by: 'host' })).toBe(true)
  expect(turnOpenedBy({ ...device, own: true })).toBe(true)
  expect(turnOpenedBy({ ...device, own: false })).toBe(false)
  // A host with no account of its own (`orca serve`, SSH, WSL) stamps no `own` on its paired devices.
  expect(turnOpenedBy({ by: 'device', deviceId: 'd1' })).toBe(true)
  expect(turnOpenedBy({ by: 'agent', deviceId: 'd1' })).toBe(true)
  const shares: Bot['shares'] = [
    {
      kind: 'account',
      shareId: 's1',
      accountId: 'a1',
      name: 'Kim',
      email: 'kim@example.com',
      addedAt: 1
    }
  ]
  expect(turnOpenedBy(device, shares)).toBe(false)
})
