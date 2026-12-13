import { describe, expect, it } from 'vitest'
import { agentPermissionArgsForLaunch } from './agent-permission-args'

describe('Doubao permission flag conflict', () => {
  const bypass = '--dangerously-bypass-approvals-and-sandbox'

  it.each([
    '--permission-mode plan',
    '--permission-mode=plan',
    '--model x --permission-mode bypass'
  ])('skips the bypass flag when user args carry %s', (userArgs) => {
    expect(agentPermissionArgsForLaunch('doubao', 'full-access', userArgs)).toBeNull()
  })

  it('still adds the bypass flag when no permission flag is present', () => {
    expect(agentPermissionArgsForLaunch('doubao', 'full-access', '--model x')).toBe(bypass)
  })
})
