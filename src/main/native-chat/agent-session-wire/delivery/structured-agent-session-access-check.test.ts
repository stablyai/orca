import { expect, it } from 'vitest'
import { stoppingAgentAccessCheck } from './structured-agent-session-access-check'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'

it('keeps a denied input rejected when provider exit cannot be proven', async () => {
  const record = agentSessionRecordFixture()
  const stopError = new Error('exit unproven')
  let reported: unknown
  const guard = stoppingAgentAccessCheck(
    {
      assertAgentAccess: async () => {
        throw new Error('access denied')
      },
      logger: {
        warn: () => {},
        error: (_message, fields) => {
          reported = fields.error
        }
      }
    },
    () => async () => {
      throw stopError
    }
  )
  await expect(guard.assertAgentAccess?.(record)).rejects.toMatchObject({
    outcome: { state: 'rejected' }
  })
  expect(reported).toBe(stopError)
})
