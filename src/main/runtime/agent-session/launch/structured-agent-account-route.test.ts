import { claudeUsesHostCredentials } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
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

it.each([true, false])('uses the last matching pick with auto-switch=%s', (autoSwitch) => {
  const input = { ...facts, autoSwitch }
  expect(route(record, input)).toEqual({ kind: 'account', accountId: autoSwitch ? 'b' : 'a' })
  expect(route(record, { ...input, hostPick: { id: 'b', by: 'automatic' } })).toEqual({
    kind: 'account',
    accountId: 'b'
  })
  expect(route(record, { ...input, hostPick: { id: 'b', by: 'person' } })).toEqual({
    kind: 'account',
    accountId: 'a'
  })
  expect(route(record, { ...input, hostPick: { id: 'a', by: 'automatic' } })).toEqual({
    kind: 'account',
    accountId: 'a'
  })
  expect(route(record, { ...input, live: true })).toEqual({ kind: 'keep-child' })
  expect(route(record, { ...input, attempt: { accountId: null } })).toEqual({
    kind: 'account',
    accountId: null
  })
})

it('only discards a move on definitive removal and never substitutes an unknown payer', () => {
  const moved = { ...record, pendingAccountMove: { accountId: null, launchFence: 1 } }
  const availability = new Map(facts.availability)
  const input = { ...facts, availability }
  expect(route(moved, input)).toEqual({ kind: 'account', accountId: null })
  availability.delete(null)
  expect(route(moved, input)).toEqual({ kind: 'unavailable' })
  availability.set(null, 'removed')
  expect(route(moved, input)).toEqual({ kind: 'account', accountId: 'a' })
  availability.set('a', 'removed')
  expect(route(moved, input)).toEqual({ kind: 'unavailable' })
  expect(route(moved, { ...input, attempt: { accountId: 'missing' } })).toEqual({
    kind: 'unavailable'
  })
  expect(moved.pendingAccountMove).toEqual({ accountId: null, launchFence: 1 })
})

it('leaves unsupported or ambiguous starts alone and ignores stale assignments', () => {
  expect(route(record)).toEqual({ kind: 'existing' })
  expect(route({ ...record, launchedAccount: undefined }, facts)).toEqual({ kind: 'existing' })
  expect(route({ ...record, providerSwitchedAtFence: 2 }, facts)).toEqual({ kind: 'existing' })
  expect(route(record, { ...facts, executionHostId: 'other' })).toEqual({ kind: 'existing' })
  expect(route(record, { ...facts, hostCredentials: false })).toEqual({ kind: 'existing' })
  expect(
    route({ ...record, pendingAccountMove: { accountId: 'b', launchFence: 2 } }, facts)
  ).toEqual({ kind: 'account', accountId: 'a' })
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

it('keeps external credentials on the existing route even for an explicit attempt', async () => {
  const environments: Record<string, string>[] = [
    { ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer test' },
    { CLAUDE_CODE_USE_FOUNDRY: '1' },
    { CLAUDE_CODE_USE_ANTHROPIC_AWS: '1' },
    { CLAUDE_SECURESTORAGE_CONFIG_DIR: '/fake' }
  ]
  for (const env of environments) {
    const hostCredentials = await claudeUsesHostCredentials('/fake', env)
    expect(route(record, { ...facts, hostCredentials, attempt: { accountId: 'b' } })).toEqual({
      kind: 'existing'
    })
  }
})
