import { describe, expect, it } from 'vitest'
import { parseCliAgent, readCliAgentLaunch } from './agent-launch-request'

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

it.each([true, false])(
  'passes Sakana model and effort through launch with createsWorktree=%s',
  (createsWorktree) => {
    const flags = new Map([
      ['model', 'fugu-max-v2.0'],
      ['effort', 'xhigh'],
      ['surface', 'chat']
    ])
    expect(readCliAgentLaunch(flags, parseCliAgent('sakana'), { createsWorktree })).toEqual({
      agent: 'sakana',
      surface: 'chat',
      sessionOptions: { model: 'fugu-max-v2.0', effort: 'xhigh' }
    })
  }
)
