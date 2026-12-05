import { describe, expect, it } from 'vitest'
import { resolveAgentStartupPlanInputs } from '../startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../startup/tui-agent-startup'
import { tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
import { structuredAgentCommandPlan } from '../startup/tui-agent-launch-command-override'
import { normalizeCustomTuiAgents } from './custom-tui-agents'

// Windows validation of custom TUI agents (stablyai/orca#47662).
// Coverage level: PLAN STRINGS, tokenizer output, and saved config ONLY.
// These tests do NOT execute a real PowerShell/host process, do NOT launch an
// agent, and do NOT perform an end-to-end resume. Real-shell argv fidelity is
// covered separately in custom-tui-agents.windows-shell.test.ts; live pane
// launch/resume remains untested here (see validation doc, untested list).

const WINDOWS_WRAPPER = '"C:\\Program Files\\Doubao CLI\\dc.exe" --profile "My Team"'

describe('custom agent launch plan on Windows (win32, plan-string level)', () => {
  it('builds a launch plan that carries a quoted space-path wrapper verbatim and a quoted prompt token', () => {
    const prompt = `fix the "login bug" on Windows`
    const plan = buildAgentStartupPlan({
      ...resolveAgentStartupPlanInputs({
        agent: 'claude',
        settings: { agentCmdOverrides: { claude: WINDOWS_WRAPPER } },
        launchCommand: WINDOWS_WRAPPER,
        platform: 'win32',
        shell: undefined,
        isRemote: false
      }),
      prompt,
      allowEmptyPromptLaunch: true
    })
    expect(plan).not.toBeNull()
    // The wrapper head passes through verbatim in the generated command string.
    expect(plan?.launchCommand.startsWith(WINDOWS_WRAPPER)).toBe(true)
    // claude's `--` separator is deliberately withheld for a non-claude wrapper (argv-prompt-separator.ts):
    // the prompt rides as the final positional token instead.
    expect(plan?.launchCommand.endsWith(`'fix the "login bug" on Windows'`)).toBe(true)
    // Plan-string level only: the tokenizer agrees the prompt stays ONE token with its quotes.
    const tokens = tokenizeStartupCommand(plan?.launchCommand ?? '', 'powershell')
    expect(tokens.ok).toBe(true)
    if (tokens.ok) {
      expect(tokens.tokens[0]).toBe('C:\\Program Files\\Doubao CLI\\dc.exe')
      expect(tokens.tokens).toContain('--profile')
      expect(tokens.tokens).toContain('My Team')
      expect(tokens.tokens).toContain(`fix the "login bug" on Windows`)
    }
    // Resume CONFIG carries the same wrapper (config persistence only —
    // a real resume relaunch is NOT exercised by this test).
    expect(plan?.launchConfig.agentCommand?.startsWith(WINDOWS_WRAPPER)).toBe(true)
  })

  it('escapes a multi-line prompt into one PowerShell literal at the string level (no raw newline in the line)', () => {
    const plan = buildAgentStartupPlan({
      ...resolveAgentStartupPlanInputs({
        agent: 'claude',
        settings: { agentCmdOverrides: { claude: WINDOWS_WRAPPER } },
        launchCommand: WINDOWS_WRAPPER,
        platform: 'win32',
        shell: undefined,
        isRemote: false
      }),
      prompt: 'first line\r\nsecond line',
      allowEmptyPromptLaunch: true
    })
    expect(plan).not.toBeNull()
    // A raw newline would terminate the PowerShell line and run the rest as a new command.
    // This asserts the PLAN STRING only; whether PowerShell actually restores the
    // escaped `r`n to CRLF argv is verified by the real-shell test file.
    expect(plan?.launchCommand).not.toMatch(/[\r\n]/)
    expect(plan?.launchCommand).toContain('`r`n')
    expect(plan?.followupPrompt).toBeNull()
  })
})

describe('Windows command normalization and parsing guards (string level)', () => {
  it('collapses a pasted CRLF command into one line so no second command survives normalization', () => {
    expect(
      normalizeCustomTuiAgents([
        { id: 'win', name: 'Doubao', agent: 'claude', command: 'dc.exe \r\nstart calc' }
      ])
    ).toEqual([{ id: 'win', name: 'Doubao', agent: 'claude', command: 'dc.exe start calc' }])
  })

  it('parses a quoted space path into the exact program and rejects shell operators', () => {
    expect(structuredAgentCommandPlan(WINDOWS_WRAPPER, 'win32')).toEqual({
      program: 'C:\\Program Files\\Doubao CLI\\dc.exe',
      prefixArgs: ['--profile', 'My Team']
    })
    expect(structuredAgentCommandPlan('dc.exe run & start calc', 'win32')).toBeNull()
    expect(structuredAgentCommandPlan('dc.exe $(calc)', 'win32')).toBeNull()
  })
})
