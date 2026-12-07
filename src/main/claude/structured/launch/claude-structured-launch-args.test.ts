import { describe, expect, it } from 'vitest'
import { StructuredAgentArgumentsError } from '../../../native-chat/agent-launch/structured-agent-arguments-error'
import { claudeStructuredLaunchArgs } from './claude-structured-launch-args'

describe('claudeStructuredLaunchArgs', () => {
  it('strips both camelCase and kebab-case allowed/disallowed tool flags', () => {
    expect(
      claudeStructuredLaunchArgs([
        '--model',
        'claude-sonnet-4-5',
        '--allowedTools',
        'Bash',
        'Read',
        '--allowed-tools',
        'Bash',
        'Edit',
        '--allowed-tools=Read,Grep',
        '--disallowedTools',
        'WebFetch',
        '--disallowed-tools',
        'WebFetch',
        'WebSearch',
        '--disallowed-tools=Bash',
        '--add-dir',
        '/extra'
      ])
    ).toEqual({
      extraArgs: { model: 'claude-sonnet-4-5' },
      additionalDirectories: ['/extra']
    })
  })

  it('strips single-value kebab-case tool flags instead of forwarding them in extraArgs', () => {
    expect(
      claudeStructuredLaunchArgs(['--allowed-tools', 'Bash', '--disallowed-tools', 'WebFetch'])
    ).toEqual({
      extraArgs: {},
      additionalDirectories: []
    })
  })

  it('still rejects multiple values for non-owned scalar flags', () => {
    expect(() => claudeStructuredLaunchArgs(['--model', 'a', 'b'])).toThrow(
      StructuredAgentArgumentsError
    )
  })
})
