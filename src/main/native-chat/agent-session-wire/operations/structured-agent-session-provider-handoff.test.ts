import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import {
  queuedPickPermissionMode,
  resolveQueuedSwitchPermission
} from './structured-agent-session-provider-handoff'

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

it.each([
  ['claude', 'full-access', undefined, { mode: 'own' as const, agentOverride: true }, 'own'],
  [
    'claude',
    'full-access',
    'full-access',
    { mode: 'own' as const, agentOverride: true },
    'full-access'
  ],
  ['claude', 'full-access', 'auto', { mode: 'own' as const, agentOverride: true }, 'auto'],
  ['claude', 'auto', undefined, { mode: 'own' as const, agentOverride: true }, 'auto'],
  ['claude', 'ask', undefined, { mode: 'own' as const, agentOverride: true }, 'ask'],
  ['claude', 'accept-edits', undefined, { mode: 'own' as const, agentOverride: true }, 'ask'],
  ['claude', 'full-access', undefined, { mode: 'auto' as const, agentOverride: true }, 'auto'],
  ['claude', 'full-access', 'full-access', { mode: 'auto' as const, agentOverride: true }, 'auto'],
  ['claude', 'full-access', undefined, { mode: 'ask' as const, agentOverride: true }, 'ask'],
  [
    'claude',
    'full-access',
    undefined,
    { mode: 'accept-edits' as const, agentOverride: true },
    'ask'
  ],
  ['claude', 'ask', undefined, { mode: 'full-access' as const, agentOverride: true }, 'ask'],
  [
    'claude',
    'full-access',
    undefined,
    { mode: 'ask' as const, agentOverride: false },
    'full-access'
  ]
])(
  'switches %s (%s, pick %s) to codex under %o => %s',
  (from, currentMode, picked, configured, expected) => {
    expect(
      queuedPickPermissionMode('codex', picked, leaving(from, currentMode), () => configured)
    ).toBe(expected)
  }
)

it('moves a chat leaving own onto the target configured mode when known, else keeps own', () => {
  expect(
    queuedPickPermissionMode('claude', undefined, leaving('codex', 'own'), () => ({
      mode: 'ask',
      agentOverride: false
    }))
  ).toBe('ask')
  expect(
    queuedPickPermissionMode('claude', undefined, leaving('codex', 'own'), () => ({
      mode: 'full-access',
      agentOverride: false
    }))
  ).toBe('full-access')
  expect(queuedPickPermissionMode('claude', undefined, leaving('codex', 'own'), undefined)).toBe(
    'own'
  )
})

it('compares explicit Hermes picks against the chat mode before rejecting narrower choices', () => {
  expect(
    queuedPickPermissionMode('hermes', 'accept-edits', leaving('claude', 'auto'), undefined)
  ).toBe('accept-edits')
  expect(
    queuedPickPermissionMode('hermes', 'full-access', leaving('claude', 'auto'), undefined)
  ).toBe('ask')
  expect(
    queuedPickPermissionMode('codex', 'auto', leaving('claude', 'full-access'), () => ({
      mode: 'ask',
      agentOverride: true
    }))
  ).toBe('ask')
})

it('treats an explicit pick equal to the resolved switch mode as user-picked, not host-assigned', () => {
  expect(
    resolveQueuedSwitchPermission('codex', 'ask', leaving('claude', 'ask'), undefined)
  ).toEqual({ mode: 'ask', assignedByHost: false })
  expect(
    resolveQueuedSwitchPermission('codex', undefined, leaving('claude', 'ask'), undefined)
  ).toEqual({ mode: 'ask', assignedByHost: true })
})
