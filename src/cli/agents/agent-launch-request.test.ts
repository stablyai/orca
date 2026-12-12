import { describe, expect, it } from 'vitest'
import { readCliAgentLaunch } from './agent-launch-request'

describe('readCliAgentLaunch --prompt', () => {
  it.each(['', '   ', '\n\t'])('rejects a blank --prompt %j', (prompt) => {
    const flags = new Map<string, string | boolean>([['prompt', prompt]])
    expect(() => readCliAgentLaunch(flags, 'claude', { createsWorktree: false })).toThrow(
      expect.objectContaining({
        code: 'invalid_argument',
        message: '--prompt requires non-whitespace text'
      })
    )
  })
})
