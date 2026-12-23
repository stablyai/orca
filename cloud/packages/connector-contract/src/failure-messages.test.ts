import { expect, it } from 'vitest'
import { ConnectorFailureSchema } from './failure-messages.js'
import failures from './test-fixtures/failure-causes.json' with { type: 'json' }

it('keeps every cause and number a machine sends', () => {
  for (const failure of failures.sent) {
    expect(ConnectorFailureSchema.parse(failure)).toEqual(failure)
  }
})

it('drops a cause, number or word it can’t read, and keeps the failure', () => {
  for (const failure of failures.unreadable) {
    expect(ConnectorFailureSchema.parse(failure)).toEqual({
      category: 'agent_error',
      agentName: 'Claude'
    })
  }
})
