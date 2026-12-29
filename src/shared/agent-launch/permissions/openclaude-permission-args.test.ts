import { describe, expect, it } from 'vitest'
import { withoutFullAccessArgs, withoutFullAccessCommand } from './agent-full-access-args'
import { agentArgsSetPermission, agentPermissionArgsForLaunch } from './agent-permission-args'

describe('OpenClaude permission argument recognition', () => {
  it.each([
    ['--permission-mode plan'],
    ['--permission-mode=acceptEdits'],
    ['--allow-dangerously-skip-permissions'],
    ['--allowed-tools Bash Edit'],
    ['--disallowed-tools WebFetch'],
    ['--yolo']
  ])('suppresses full-access injection when user args already pass %s', (userArgs) => {
    expect(agentArgsSetPermission('openclaude', userArgs)).toBe(true)
    expect(agentPermissionArgsForLaunch('openclaude', 'full-access', userArgs)).toBeNull()
  })

  it.each([
    ['--yolo', ''],
    ['--model sonnet --yolo', '--model sonnet'],
    ['--provider openai --yolo', '--provider openai'],
    ['--permission-mode fullAccess --verbose', '--verbose'],
    ['--permission-mode=fullAccess --verbose', '--verbose'],
    ['--permission-mode bypassPermissions', ''],
    // A required value consumes `--`, so it ends no options.
    ['--allowed-tools -- --yolo', '--allowed-tools --'],
    ['--model -- --permission-mode fullAccess', '--model --'],
    ['--provider -- --yolo', '--provider --'],
    ['--permission-mode plan -- --yolo', '--permission-mode plan -- --yolo']
  ])('cuts full access from %s when it is blocked', (args, allowed) => {
    expect(withoutFullAccessArgs('openclaude', args, 'posix')).toBe(allowed)
    expect(withoutFullAccessCommand('openclaude', `openclaude ${args}`, 'posix')).toBe(
      `openclaude ${allowed}`.trim()
    )
  })
})
