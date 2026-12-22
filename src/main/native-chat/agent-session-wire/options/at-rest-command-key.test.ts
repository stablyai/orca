import { expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { atRestCommandKey } from './at-rest-command-key'

it('keys at-rest commands by the saved chat profile', () => {
  const record: Pick<
    AgentSessionRecord,
    'provider' | 'accountHome' | 'location' | 'options' | 'launchDirectory'
  > = {
    provider: 'hermes',
    accountHome: { variable: 'HERMES_HOME', path: '/home/u/.hermes' },
    location: {
      workspaceId: 'w',
      executionHostId: 'local',
      wslDistro: null,
      workspaceKind: 'folder'
    },
    options: {}
  }
  const base = atRestCommandKey(record, false)
  const work = atRestCommandKey({ ...record, options: { profile: 'work' } }, false)
  expect(work).not.toBe(base)
  expect(atRestCommandKey({ ...record, options: { profile: 'work' } }, false)).toBe(work)
})
