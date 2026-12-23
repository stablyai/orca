import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { pickAgentSessionOption } from './agent-session-record-options'

it('keeps a resting Codex chat opted out after switching away and back to the same model', () => {
  const saved = agentSessionRecordFixture({
    sessionId: 'resting',
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
    options: { model: 'alpha', effort: 'high', cyberAccessProgram: 'daybreakBlue' }
  })
  const pick = (record: typeof saved, value: string) =>
    pickAgentSessionOption(record, {
      sessionId: saved.sessionId,
      fence: saved.lease.runtimeFence,
      key: 'model',
      value,
      models: [{ id: 'alpha', label: 'Alpha', isDefault: true, efforts: [] }],
      now: record.updatedAt + 1
    })

  const implicit = { ...saved, options: { cyberAccessProgram: 'daybreakBlue' } }
  expect(pick(implicit, 'alpha').options?.cyberAccessProgram).toBe('daybreakBlue')
  expect(pick(implicit, 'beta').options?.cyberAccessProgram).toBe('standard')
  const same = pick(saved, 'alpha')
  const returned = pick(pick(same, 'beta'), 'alpha')
  expect(same.options?.cyberAccessProgram).toBe('daybreakBlue')
  expect(returned.options).toEqual({
    model: 'alpha',
    effort: 'high',
    cyberAccessProgram: 'standard'
  })
})
