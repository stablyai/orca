import { expect, it } from 'vitest'
import { pluginHistorySessionLinker } from './plugin-agent-history-session-links'

it('uses proven history links without assigning an id to another transcript or host', () => {
  const first = {
    paneKey: 'pane-one',
    agentType: 'codex',
    providerSession: { id: 'provider-one', transcriptPath: '/account-a/session.jsonl' },
    orcaSessionId: 'orca-first',
    state: 'working' as const,
    stateStartedAt: 0
  }
  const byHistory = pluginHistorySessionLinker([
    first,
    {
      ...first,
      paneKey: 'pane-two',
      orcaSessionId: 'orca-second',
      providerSession: {
        id: 'provider-one',
        transcriptPath: '/account-b/session.jsonl'
      }
    },
    {
      ...first,
      paneKey: 'pane-three',
      orcaSessionId: 'orca-third',
      providerSession: {
        id: 'provider-ambiguous',
        transcriptPath: '/shared/conflict.jsonl'
      }
    },
    {
      ...first,
      paneKey: 'pane-four',
      orcaSessionId: 'orca-fourth',
      providerSession: {
        id: 'provider-ambiguous',
        transcriptPath: '/shared/conflict.jsonl'
      }
    }
  ])
  const row = {
    agent: 'codex',
    sessionId: 'provider-one',
    filePath: '/account-a/session.jsonl',
    hostId: 'local'
  }

  expect(byHistory(row)).toBe('orca-first')
  expect(byHistory({ ...row, filePath: '/account-b/session.jsonl' })).toBe('orca-second')
  expect(byHistory({ ...row, filePath: '/account-c/session.jsonl' })).toBeUndefined()
  expect(byHistory({ ...row, hostId: 'runtime:other' })).toBeUndefined()
  expect(
    byHistory({ ...row, sessionId: 'provider-ambiguous', filePath: '/shared/conflict.jsonl' })
  ).toBeUndefined()
})
