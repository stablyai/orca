import { createClaudeCodeProcessSpawn } from '../../child-process/claude-agent-sdk-process-spawn'
import { afterEach, expect, it } from 'vitest'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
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

it('checks the final Claude argv even when the team rule arrived after query', () => {
  const child = createClaudeCodeProcessSpawn(
    () => {
      throw new Error('reached spawner')
    },
    'darwin',
    { pathToClaudeCodeExecutable: 'claude', optInOwnPermission: true }
  )
  const run = (...args: string[]) =>
    child.spawn({ command: 'claude', args, env: {}, signal: new AbortController().signal })
  setAgentFullAccessPolicy(() => true)
  expect(allowedClaudeLaunchOptions(claudeStructuredPermissionOptions('own'), true)).toMatchObject({
    permissionMode: 'default'
  })
  expect(() => run()).toThrow('Full access is blocked')
  expect(() => run('--permission-mode=default', '--dangerously-skip-permissions')).toThrow(
    'Full access is blocked'
  )
  expect(() => run('--permission-mode=default')).toThrow('reached spawner')
})
