import { afterEach, expect, it } from 'vitest'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import {
  allowedClaudeLaunchOptions,
  claudeStructuredPermissionOptions
} from './claude-structured-permission-options'

afterEach(() => setAgentFullAccessPolicy(() => false))

it('asks when the team rule arrives after the launch options were built', () => {
  const full = claudeStructuredPermissionOptions('full-access')
  const built = { ...full, extraArgs: { ...full.extraArgs, verbose: null } }
  expect(allowedClaudeLaunchOptions(built)).toBe(built)
  setAgentFullAccessPolicy(() => true)
  expect(allowedClaudeLaunchOptions(built)).toEqual({
    permissionMode: 'default',
    extraArgs: { verbose: null }
  })
  const own = claudeStructuredPermissionOptions('own')
  expect(allowedClaudeLaunchOptions(own)).toBe(own)
})
