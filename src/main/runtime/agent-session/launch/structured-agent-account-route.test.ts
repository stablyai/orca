import { reconcileAccountMove } from '../records/agent-session-account-move'
import { commitAgentSessionProviderSwitch } from '../records/agent-session-record-provider-switch'
import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { structuredAgentAccountRoute as route } from './structured-agent-account-route'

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
  expect(route(moved, input)).toEqual({ kind: 'unavailable' })
  availability.set(null, 'removed')
  expect(route(moved, input)).toEqual({ kind: 'unavailable' })
  availability.set('c', 'removed')
  const lost = { ...record, pendingAccountMove: { accountId: 'c', launchFence: 1 } }
  expect(route(lost, input)).toEqual({ kind: 'unavailable' })
  expect(route(moved, { ...input, attempt: { accountId: 'missing' } })).toEqual({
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
