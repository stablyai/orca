import { describe, expect, it, vi } from 'vitest'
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

it('requires an independent prompt to be explicit in chat without changing launch replay', () => {
  const flags = new Map<string, string | boolean>([['prompt', 'Audit the sample']])
  const read = () => readCliAgentLaunch(flags, 'antigravity', { createsWorktree: false })
  try {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', undefined)
    vi.stubEnv('ORCA_STRUCTURED_SESSION', undefined)
    const manual = read()
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'fixture')
    expect(read).toThrow(/worker-start/)
    flags.set('standalone', true)
    expect(read()).toEqual(manual)
    flags.delete('standalone')
    const operationId = '1797480000000-11111111111111111111111111111111'
    flags.set('retry-launch', operationId)
    expect(read()).toEqual({ ...manual, operationId })
  } finally {
    vi.unstubAllEnvs()
  }
})
