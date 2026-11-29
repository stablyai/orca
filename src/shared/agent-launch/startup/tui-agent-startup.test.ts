import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from './tui-agent-startup'
import type { AgentStartupShell } from './tui-agent-startup-shell'
import type { TuiAgent } from '../catalog/tui-agent'

it.each(['\n', '\r', '\r\n'])('rejects a multiline argv prompt in cmd (%j)', (lineBreak) => {
  expect(() =>
    buildAgentStartupPlan({
      agent: 'san',
      prompt: `Review the README${lineBreak}Summarize the setup`,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'cmd'
    })
  ).toThrow('Command Prompt cannot pass a multiline startup prompt.')
})

function promptLaunch(
  agentArgs: string,
  shell: AgentStartupShell,
  agent: TuiAgent = 'claude',
  cmdOverride?: string
): string | undefined {
  return buildAgentStartupPlan({
    agent,
    prompt: 'Reply OK',
    cmdOverrides: cmdOverride ? { [agent]: cmdOverride } : {},
    platform: shell === 'posix' ? 'darwin' : 'win32',
    shell,
    agentArgs
  })?.launchCommand
}

describe('argv prompt separator (#48072)', () => {
  it('passes a San prompt as text rather than a CLI flag', () => {
    const plan = buildAgentStartupPlan({
      agent: 'san',
      prompt: '--help',
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix'
    })

    expect(plan?.launchCommand).toBe("san '--' '--help'")
  })

  it('honors the San terminator in a resolved command, not the wrapper terminator', () => {
    expect(promptLaunch('', 'posix', 'san', 'mise exec -- /opt/bin/san --resume --')).toBe(
      "mise exec -- /opt/bin/san --resume -- 'Reply OK'"
    )
    expect(promptLaunch('', 'posix', 'san', 'mise exec -- /opt/bin/san --resume')).toBe(
      "mise exec -- /opt/bin/san --resume '--' 'Reply OK'"
    )
  })

  it.each([
    ['san', 'env san --', "env san -- 'Reply OK'"],
    [
      'san',
      'env SAN_PROFILE=work san --persona --',
      "env SAN_PROFILE=work san --persona -- '--' 'Reply OK'"
    ],
    ['devin', 'mise exec -- devin --', "mise exec -- devin -- 'Reply OK'"],
    ['devin', 'mise exec -- devin', "mise exec -- devin '--' 'Reply OK'"]
  ] as const)('uses the resolved %s option tokens in %s', (agent, command, expected) => {
    expect(promptLaunch('', 'posix', agent, command)).toBe(expected)
  })

  it.each(['--plugin-dir', '--persona', '--print', '-p'])(
    'adds a San terminator when %s consumes the existing `--`',
    (option) => {
      expect(promptLaunch('--', 'posix', 'san', `san ${option}`)).toBe(
        `san ${option} '--' '--' 'Reply OK'`
      )
    }
  )

  it('ends option parsing so a trailing variadic flag cannot take the prompt', () => {
    expect(promptLaunch('--permission-mode auto --disallowedTools Agent', 'posix')).toBe(
      "claude '--permission-mode' 'auto' '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
  })

  it('quotes the separator so a PowerShell function or .ps1 shim forwards it', () => {
    expect(promptLaunch('--disallowedTools Agent', 'powershell')).toBe(
      "claude '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
    expect(promptLaunch('--disallowedTools Agent', 'cmd')).toBe(
      'claude "--disallowedTools" "Agent" "--" "Reply OK"'
    )
  })

  it('adds no second separator when the args already end option parsing', () => {
    expect(promptLaunch('--disallowedTools Agent --', 'posix')).toBe(
      "claude '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
    expect(
      promptLaunch('', 'posix', 'claude', 'mise exec -- claude --disallowedTools Agent --')
    ).toBe("mise exec -- claude --disallowedTools Agent -- 'Reply OK'")
  })

  it('still separates when the `--` is an option value', () => {
    expect(promptLaunch('--append-system-prompt -- --disallowedTools Agent', 'posix')).toBe(
      "claude '--append-system-prompt' '--' '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
  })

  it('ignores a `--` inside a wrapper command override', () => {
    expect(promptLaunch('', 'posix', 'grok', 'mise exec -- grok')).toBe(
      "mise exec -- grok '--' 'Reply OK'"
    )
    expect(promptLaunch('--disallowedTools Agent', 'posix', 'claude', 'mise exec -- claude')).toBe(
      "mise exec -- claude '--disallowedTools' 'Agent' '--' 'Reply OK'"
    )
  })

  it('adds no separator when a Claude override wrapper is not claude itself', () => {
    // Happy appends `--settings <hooks.json>` after the forwarded args.
    expect(promptLaunch('--disallowedTools Agent', 'posix', 'claude', 'happy')).toBe(
      "happy '--disallowedTools' 'Agent' 'Reply OK'"
    )
  })
})
