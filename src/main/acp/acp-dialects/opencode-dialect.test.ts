import { describe, expect, it } from 'vitest'
import { advertisesSessionSteering } from './acp-dialect'
import { OPENCODE_ACP_DIALECT, OPENCODE_REACTIVE_ACP_DIALECT } from './opencode-dialect'

describe('OpenCode session steering', () => {
  it('steers when the server advertises steering', () => {
    expect(OPENCODE_ACP_DIALECT.sessionSteering).toBe(advertisesSessionSteering)
    expect(OPENCODE_REACTIVE_ACP_DIALECT.sessionSteering).toBe(advertisesSessionSteering)
  })
})
