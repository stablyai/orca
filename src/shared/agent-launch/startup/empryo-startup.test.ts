import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from './tui-agent-startup'

function launchCommand(prompt: string, shell: 'posix' | 'powershell' | 'cmd' = 'posix') {
  return buildAgentStartupPlan({
    agent: 'empryo',
    prompt,
    cmdOverrides: {},
    platform: shell === 'posix' ? 'linux' : 'win32',
    shell
  })?.launchCommand
}

describe('Empryo prompt delivery', () => {
  it.each([
    ['posix', "empryo --new-session ' --headless'"],
    ['powershell', "empryo --new-session ' --headless'"],
    ['cmd', 'empryo --new-session " --headless"']
  ] as const)('keeps an option-shaped prompt a prompt on %s', (shell, command) => {
    expect(launchCommand('--headless', shell)).toBe(command)
  })

  it('pads a prompt that starts with a list dash', () => {
    expect(launchCommand('- fix the flaky test')).toBe(
      "empryo --new-session ' - fix the flaky test'"
    )
  })

  it('leaves dashes inside a prompt alone', () => {
    expect(launchCommand('explain --headless')).toBe("empryo --new-session 'explain --headless'")
  })

  it('still pads a prompt that equals a subcommand', () => {
    expect(launchCommand('doctor')).toBe("empryo --new-session 'doctor '")
  })
})
