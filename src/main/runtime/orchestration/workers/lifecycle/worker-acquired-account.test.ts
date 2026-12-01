import { expect, it } from 'vitest'
import { withAcquiredAgentSessionAccount } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { agentSessionRecordFixture } from '../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { validatedWorkerAccount } from './worker-acquired-account'

it('exposes only an account acquired on this host', () => {
  const record = withAcquiredAgentSessionAccount(agentSessionRecordFixture(), {
    generation: 'generation-1',
    recipe: { route: 'managed', accountId: 'account-1', home: '/account' }
  })
  expect(validatedWorkerAccount(record, 'local')).toEqual({
    provider: 'claude',
    accountId: 'account-1'
  })
  expect(validatedWorkerAccount(record, 'another-host')).toBeUndefined()
})
