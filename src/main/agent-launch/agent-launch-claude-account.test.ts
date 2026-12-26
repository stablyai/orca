import { describe, expect, it } from 'vitest'
import { computeAgentLaunchFingerprint } from '#shared/agent-launch/contracts/agent-launch-operation'
import {
  assertClaudeLaunchAccountAdmissible,
  assertClaudeLaunchAccountUsable
} from './agent-launch-claude-account'

describe('assertClaudeLaunchAccountAdmissible', () => {
  it('leaves a launch without --account alone, whatever its agent or mode', () => {
    expect(() => assertClaudeLaunchAccountAdmissible({ agent: 'codex' }, 'terminal')).not.toThrow()
    expect(() => assertClaudeLaunchAccountAdmissible({ agent: 'claude' }, 'terminal')).not.toThrow()
  })

  it('refuses --account for an agent other than Claude', () => {
    expect(() =>
      assertClaudeLaunchAccountAdmissible({ agent: 'codex', claudeAccountId: 'work' }, 'structured')
    ).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
  })

  it('refuses --account for a terminal launch, which would follow the host selection', () => {
    expect(() =>
      assertClaudeLaunchAccountAdmissible({ agent: 'claude', claudeAccountId: 'work' }, 'terminal')
    ).toThrow(expect.objectContaining({ code: 'capability_unsupported' }))
    expect(() =>
      assertClaudeLaunchAccountAdmissible(
        { agent: 'claude', claudeAccountId: 'work' },
        'structured'
      )
    ).not.toThrow()
  })
})

it('refuses --account on a host that does not manage Claude accounts', () => {
  expect(() => assertClaudeLaunchAccountUsable('work', null)).toThrow(
    expect.objectContaining({ code: 'capability_unsupported' })
  )
})

it('never replays a launch for a retry that names another account, or none', () => {
  const launch = { agent: 'claude', target: { kind: 'existing' as const, worktree: 'id:repo::/w' } }
  const work = computeAgentLaunchFingerprint({ ...launch, claudeAccountId: 'work' })
  expect(computeAgentLaunchFingerprint({ ...launch, claudeAccountId: 'personal' })).not.toBe(work)
  expect(computeAgentLaunchFingerprint(launch)).not.toBe(work)
  expect(computeAgentLaunchFingerprint({ ...launch, claudeAccountId: 'work' })).toBe(work)
})
