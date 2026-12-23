import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from './tui-agent-startup'

describe('MiniMax Code prompt delivery', () => {
  it.each([
    ['posix', `mcode '--' 'Fix Bob'"'"'s parser & "$HOME"'`],
    ['powershell', `mcode '--' 'Fix Bob''s parser & "$HOME"'`],
    ['cmd', `mcode "--" "Fix Bob's parser & ""$HOME"""`]
  ] as const)('quotes a single-line prompt for %s', (shell, command) => {
    const plan = buildAgentStartupPlan({
      agent: 'minimax-code',
      prompt: `Fix Bob's parser & "$HOME"`,
      cmdOverrides: {},
      platform: shell === 'posix' ? 'linux' : 'win32',
      shell
    })
    expect(plan?.launchCommand).toBe(command)
    expect(plan?.followupPrompt).toBeNull()
  })

  it.each(['first line\nsecond line', 'first line\r\nsecond line', 'first line\rsecond line'])(
    'preserves a cmd multiline prompt for post-start delivery: %j',
    (prompt) => {
      const plan = buildAgentStartupPlan({
        agent: 'minimax-code',
        prompt,
        cmdOverrides: {},
        platform: 'win32',
        shell: 'cmd'
      })
      expect(plan?.launchCommand).toBe('mcode')
      expect(plan?.followupPrompt).toBe(prompt)
    }
  )

  it.each([
    ['posix', "mcode '--' 'first line\nsecond line'"],
    ['powershell', 'mcode \'--\' "first line`nsecond line"']
  ] as const)('keeps multiline argv delivery for %s', (shell, command) => {
    const plan = buildAgentStartupPlan({
      agent: 'minimax-code',
      prompt: 'first line\nsecond line',
      cmdOverrides: {},
      platform: shell === 'posix' ? 'linux' : 'win32',
      shell
    })
    expect(plan?.launchCommand).toBe(command)
    expect(plan?.followupPrompt).toBeNull()
  })
})
