import { describe, expect, it } from 'vitest'
import { withoutSetupFlagHint } from './project-format'

describe('withoutSetupFlagHint', () => {
  it('removes runtime advice without changing matching text inside a path', () => {
    expect(
      withoutSetupFlagHint(
        'Setup failed at /tmp/example or pass --setup run/project; pass --setup run to run it.'
      )
    ).toBe('Setup failed at /tmp/example or pass --setup run/project.')
  })
})
