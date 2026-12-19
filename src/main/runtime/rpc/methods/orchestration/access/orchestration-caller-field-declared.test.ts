import { describe, expect, it } from 'vitest'
import { ORCHESTRATION_METHODS } from '../orchestration'

// The session entry fills only the declared caller field; a required `from` left undeclared
// arrives undefined from every agent session and fails the schema.
describe('orchestration caller field', () => {
  it('is declared by every method whose params require from', () => {
    const undeclared = ORCHESTRATION_METHODS.filter((method) => {
      const result = method.params?.safeParse({})
      const requiresFrom =
        result?.success === false && result.error.issues.some((issue) => issue.path[0] === 'from')
      return requiresFrom && method.orchestrationAccess.caller !== 'from'
    }).map((method) => method.name)
    expect(undeclared).toEqual([])
  })
})
