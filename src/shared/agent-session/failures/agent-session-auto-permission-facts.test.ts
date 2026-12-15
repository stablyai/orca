import { expect, it } from 'vitest'
import { AgentSessionFailureFactSchema } from './agent-session-failure-fact-schema'
import { readAgentSessionFailureFact } from './agent-session-failure'
import { parseAgentSessionWriteFailure } from './agent-session-write-failure'

it('preserves the host restriction alongside provider diagnostics only for refused Auto', () => {
  const start = {
    kind: 'autoPermissionUnavailable',
    appArmorRestrictsUserns: true,
    detail: { text: 'provider diagnostic', audience: 'log' }
  }
  const pick = {
    kind: 'refused',
    code: 'agent_session_operation_invalid',
    details: {
      reason: 'autoPermissionUnavailable',
      agent: 'antigravity',
      appArmorRestrictsUserns: true
    }
  }
  expect(readAgentSessionFailureFact(AgentSessionFailureFactSchema.parse(start))).toEqual(start)
  expect(parseAgentSessionWriteFailure(pick)).toEqual(pick)
  expect(readAgentSessionFailureFact({ ...start, kind: 'startFailed' })).not.toHaveProperty(
    'appArmorRestrictsUserns'
  )
  expect(
    parseAgentSessionWriteFailure({
      ...pick,
      details: { ...pick.details, reason: 'optionRejected' }
    })
  ).toEqual({ ...pick, details: { reason: 'optionRejected' } })
})
