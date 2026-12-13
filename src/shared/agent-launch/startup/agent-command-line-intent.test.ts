import { describe, expect, it } from 'vitest'
import {
  getAgentLaunchCommandToken,
  getAgentLaunchExecutableName,
  recognizeAgentLaunchCommand
} from './agent-command-line-intent'
import { withCodexStartupImageCommand } from './codex-startup-image-command'

describe('PowerShell call operator in launch intent (#62791)', () => {
  it('recognizes the agent behind a PowerShell call operator', () => {
    const command = `& "C:\\Program Files\\Anthropic\\claude.exe" --model fast`
    expect(getAgentLaunchCommandToken(command)).toBe('C:\\Program Files\\Anthropic\\claude.exe')
    expect(getAgentLaunchExecutableName(command)).toBe('claude')
  })

  it('recognizes Codex through the PowerShell image wrapper script block', () => {
    const command = withCodexStartupImageCommand(
      '& "C:\\Program Files\\codex\\codex.exe" --model x',
      'powershell'
    )
    expect(command.startsWith('& { ')).toBe(true)
    expect(recognizeAgentLaunchCommand(command)?.agent).toBe('codex')
  })
})
