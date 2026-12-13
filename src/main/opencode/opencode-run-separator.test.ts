import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../shared/agent-launch/startup/tui-agent-startup'
import { adjustOpenCodeRunPromptSeparator } from './opencode-run-separator'

function openCodeRunLaunch(prompt: string): string {
  const plan = buildAgentStartupPlan({
    agent: 'opencode',
    prompt,
    cmdOverrides: { opencode: 'opencode run' },
    platform: 'win32',
    shell: 'powershell'
  })
  if (!plan) {
    throw new Error('expected an OpenCode run launch plan')
  }
  return plan.launchCommand
}

describe('adjustOpenCodeRunPromptSeparator', () => {
  it('quotes the separator the launch planner wrote for a PowerShell prompt', () => {
    const launch = openCodeRunLaunch('-v crashes on start')
    expect(launch).toBe("opencode run -- '-v crashes on start'")
    expect(adjustOpenCodeRunPromptSeparator(launch, 'powershell', 'v1')).toBe(
      "opencode run '--' '-v crashes on start'"
    )
    expect(adjustOpenCodeRunPromptSeparator(launch, 'powershell', 'v2')).toBe(
      "opencode run '-v crashes on start'"
    )
  })

  it('quotes the separator for a PowerShell shim on OpenCode 1', () => {
    expect(
      adjustOpenCodeRunPromptSeparator("opencode run -- '-v crashes on start'", 'powershell', 'v1')
    ).toBe("opencode run '--' '-v crashes on start'")
    expect(
      adjustOpenCodeRunPromptSeparator(
        `& 'C:\\tools\\opencode.cmd' run -- 'Reply OK'`,
        'powershell',
        'v1'
      )
    ).toBe(`& 'C:\\tools\\opencode.cmd' run '--' 'Reply OK'`)
  })

  it('leaves the separator alone on shells that forward a bare -- to the binary', () => {
    expect(adjustOpenCodeRunPromptSeparator(`opencode run -- "-v"`, 'cmd', 'v1')).toBe(
      `opencode run -- "-v"`
    )
    expect(adjustOpenCodeRunPromptSeparator(`opencode run -- '-v'`, 'posix', 'v1')).toBe(
      `opencode run -- '-v'`
    )
  })

  it('removes the separator for OpenCode 2, which strands it on its root command', () => {
    expect(adjustOpenCodeRunPromptSeparator(`opencode run -- 'Reply OK'`, 'powershell', 'v2')).toBe(
      `opencode run 'Reply OK'`
    )
    expect(adjustOpenCodeRunPromptSeparator(`opencode run -- 'Reply OK'`, 'posix', 'v2')).toBe(
      `opencode run 'Reply OK'`
    )
    expect(adjustOpenCodeRunPromptSeparator(`opencode run -- 'a -- b'`, 'posix', 'v2')).toBe(
      `opencode run 'a -- b'`
    )
  })

  it('keeps an already quoted separator and ignores non-run commands or unknown versions', () => {
    expect(adjustOpenCodeRunPromptSeparator(`opencode run '--' '-v'`, 'powershell', 'v1')).toBe(
      `opencode run '--' '-v'`
    )
    expect(adjustOpenCodeRunPromptSeparator(`opencode --prompt 'hi'`, 'powershell', 'v1')).toBe(
      `opencode --prompt 'hi'`
    )
    expect(adjustOpenCodeRunPromptSeparator(`opencode run -- '-v'`, 'powershell', 'unknown')).toBe(
      `opencode run -- '-v'`
    )
  })
})
