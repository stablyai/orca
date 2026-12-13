import { describe, expect, it } from 'vitest'
import { traeUserLaunchArgs } from './trae-launch-args'
import { argumentProblemOf } from '../native-chat/agent-launch/structured-agent-arguments-error'

describe('Trae chat argument boundary', () => {
  it('only forwards tool restrictions and rejects mode or permission overrides without operands', () => {
    expect(traeUserLaunchArgs(['--disallowed-tool', 'Bash(rm:*)'])).toEqual([
      '--disallowed-tool',
      'Bash(rm:*)'
    ])
    for (const args of [
      ['--yolo'],
      ['-c', 'sandbox_mode="danger-full-access"'],
      ['--config=sandbox_mode="danger-full-access"'],
      ['--enable', 'shell_tool'],
      ['--allowed-tool', 'Bash(*)'],
      ['--worktree'],
      ['exec'],
      ['--remote', 'secret-host'],
      ['--disallowed-tool= ']
    ]) {
      expect(() => traeUserLaunchArgs(args)).toThrow()
      try {
        traeUserLaunchArgs(args)
      } catch (error) {
        expect(JSON.stringify(argumentProblemOf(error))).not.toContain('secret-host')
        expect(JSON.stringify(argumentProblemOf(error))).not.toContain('danger-full-access')
      }
    }
  })
})
