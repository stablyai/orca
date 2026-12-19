import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { queuedPickPermissionMode } from './structured-agent-session-provider-handoff'

const leaving = (provider: string, permissionMode?: string) =>
  agentSessionRecordFixture({ sessionId: 'session-1', provider, permissionMode })

it.each([
  ['pi', 'ask', undefined, 'ask'],
  ['aug', 'full-access', undefined, 'full-access'],
  ['pi', 'ask', 'full-access', 'ask'],
  ['pi', 'full-access', 'ask', 'ask']
])(
  'moves a chat off %s onto its configured %s, which a pick of %s may narrow but never widen',
  (provider, configured, picked, committed) => {
    expect(queuedPickPermissionMode('codex', picked, leaving(provider), () => configured)).toBe(
      committed
    )
  }
)

it('moves a chat off Pi onto Ask where nothing configures its next agent', () => {
  expect(queuedPickPermissionMode('codex', 'full-access', leaving('pi'), undefined)).toBeUndefined()
})

it('keeps a chat that asks on its own mode, whatever is configured', () => {
  expect(
    queuedPickPermissionMode('codex', undefined, leaving('claude', 'ask'), () => 'full-access')
  ).toBe('ask')
})
