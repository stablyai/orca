import { afterEach, expect, it } from 'vitest'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import {
  allowedClaudeLaunchOptions,
  claudePermissionModeFor,
  claudeStructuredPermissionOptions
} from './claude-structured-permission-options'

afterEach(() => setAgentFullAccessPolicy(() => false))

it("maps Don't ask to Claude's dontAsk without enabling bypass", () => {
  expect(claudePermissionModeFor('dont-ask')).toBe('dontAsk')
  const options = claudeStructuredPermissionOptions('dont-ask')
  expect(options).toEqual({ permissionMode: 'dontAsk' })
  expect(options.extraArgs).toBeUndefined()
  setAgentFullAccessPolicy(() => true)
  expect(allowedClaudeLaunchOptions(options)).toBe(options)
})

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
