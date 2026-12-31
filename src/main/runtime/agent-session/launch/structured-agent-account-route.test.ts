import * as routes from './structured-agent-account-route'

import { reconcileAccountMove } from '../records/agent-session-account-move'
import { commitAgentSessionProviderSwitch } from '../records/agent-session-record-provider-switch'
import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
const route = routes.structuredAgentAccountRoute

const record = agentSessionRecordFixture({
  sessionId: 'chat',
  launchedAccount: {
    route: 'managed',
    accountId: 'a',
    fence: 1,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/a' }
  }
})
const facts = {
  executionHostId: 'local',
  provider: 'claude',
  hostCredentials: true,
  live: false,
  selectedId: 'b',
  autoSwitch: false,
  hostPick: { id: 'b', by: 'person', keep: true },
  availability: new Map<string | null, 'available' | 'unavailable' | 'removed'>([
    ['a', 'available'],
    ['b', 'available'],
    [null, 'available']
  ])
} as const

it('never sends a moved chat back when the account it was moved to is gone or unknown', () => {
  const moved = { ...record, pendingAccountMove: { accountId: null, launchFence: 1 } }
  const availability = new Map(facts.availability)
  const input = { ...facts, availability }
  expect(route(moved, input)).toEqual({ kind: 'account', accountId: null })
  availability.delete(null)
  expect(route(moved, input)).toMatchObject({ kind: 'unavailable', reason: 'cannot_check' })
  availability.set(null, 'removed')
  expect(route(moved, input)).toMatchObject({ kind: 'unavailable', reason: 'removed' })
  availability.set('c', 'removed')
  const lost = { ...record, pendingAccountMove: { accountId: 'c', launchFence: 1 } }
  expect(route(lost, input)).toEqual({ kind: 'unavailable', accountId: 'c', reason: 'removed' })
  expect(route(moved, { ...input, attempt: { accountId: 'missing' } })).toMatchObject({
    kind: 'unavailable'
  })
  expect(moved.pendingAccountMove).toEqual({ accountId: null, launchFence: 1 })
})

it('preserves a move on the same proof and drops it with a provider change', () => {
  const pendingAccountMove = { accountId: 'b', launchFence: 1 }
  const assigned = { ...record, pendingAccountMove }
  expect(reconcileAccountMove(assigned, { ...assigned }, 'fresh').pendingAccountMove).toEqual(
    pendingAccountMove
  )
  const switched = commitAgentSessionProviderSwitch(assigned, {
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/other' },
    now: 1
  })
  expect(switched.pendingAccountMove).toBeUndefined()
  expect(switched.launchedAccount).toBeUndefined()
})

it('only a matching manual Keep can override the selection for a proven Claude chat', () => {
  for (const hostPick of [
    undefined,
    { id: 'b', by: 'automatic' },
    { id: 'a', by: 'person', keep: true },
    { id: 'b', by: 'person' }
  ] as const) {
    expect(route(record, { ...facts, hostPick })).toEqual({ kind: 'existing' })
  }
  expect(route(record, { ...facts, autoSwitch: true })).toEqual({ kind: 'account', accountId: 'a' })
  expect(route({ ...record, launchedAccount: undefined }, facts)).toEqual({ kind: 'existing' })
  expect(route(record, { ...facts, hostCredentials: false })).toEqual({ kind: 'existing' })
  expect(
    route({ ...record, location: { ...record.location, wslDistro: 'Ubuntu' } }, facts)
  ).toEqual({ kind: 'existing' })
  expect(route(record, { ...facts, availability: new Map([['a', 'unavailable']]) })).toMatchObject({
    reason: 'signed_out'
  })
})
