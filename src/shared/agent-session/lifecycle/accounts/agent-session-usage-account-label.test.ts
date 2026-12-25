import { expect, it } from 'vitest'
import { supportsSessionAccountUsage as supports } from './agent-session-account-usage'
import { agentSessionUsageAccountLabel as label } from './agent-session-usage-account-label'
const t = (_key: string, fallback: string) => fallback
it('preserves the identity for system, named-only and enterprise logins', () => {
  expect(label({ kind: 'system', email: 'person@example.test' }, t, 'claude')).toBe(
    'System default · person@example.test'
  )
  expect(label({ kind: 'managed', displayName: 'Team', email: '' }, t, 'antigravity')).toBe('Team')
  expect(
    label(
      { kind: 'billing', method: 'oauth-business', email: 'team@example.test' },
      t,
      'antigravity'
    )
  ).toBe('Gemini Enterprise · team@example.test')
  expect(label({ kind: 'managed', email: '' }, t, 'antigravity')).toBe('Saved Google account')
  expect(label({ kind: 'unknown', reason: 'signedOut' }, t, 'claude')).toBe('Not signed in')
})

it('limits account reads to supported chats on the serving host', () => {
  const location = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'fixture',
    workspaceKind: 'folder'
  } as const
  for (const provider of ['codex', 'claude', 'antigravity'] as const) {
    expect(supports({ provider, location })).toBe(true)
    expect(supports({ provider, location: { ...location, executionHostId: 'ssh:remote' } })).toBe(
      false
    )
    expect(supports({ provider, location: { ...location, wslDistro: 'Ubuntu' } })).toBe(false)
  }
  expect(supports({ provider: 'opencode', location })).toBe(false)
})
