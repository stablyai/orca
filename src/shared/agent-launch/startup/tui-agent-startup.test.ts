import { describe, expect, it } from 'vitest'
import { buildAgentDraftLaunchPlan, buildAgentStartupPlan } from './tui-agent-startup'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'
import {
  buildStartupCommandSubmission,
  hasControlByte
} from '../../shell/launch/startup-command-submission'
import type { TuiAgent } from '../catalog/tui-agent'
import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'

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

  describe.each<[AgentStartupShell, (arg: string) => string]>([
    ['posix', (arg) => `'${arg}'`],
    ['powershell', (arg) => `'${arg}'`],
    ['cmd', (arg) => `"${arg}"`]
  ])('Codex separator on %s', (shell, quote) => {
    const codexLaunch = (prompt: string, cmdOverride?: string, agentArgs = '') =>
      buildAgentStartupPlan({
        agent: 'codex',
        prompt,
        cmdOverrides: cmdOverride ? { codex: cmdOverride } : {},
        platform: shell === 'posix' ? 'darwin' : 'win32',
        shell,
        agentArgs
      })?.launchCommand
    const inputArgs =
      shell === 'posix' ? ` ${quote('-c')} ${quote('disable_paste_burst=true')}` : ''

    it('separates dash and subcommand prompts', () => {
      expect(codexLaunch('- [ ] add tests')).toBe(
        `codex${inputArgs} ${quote('--')} ${quote('- [ ] add tests')}`
      )
      expect(codexLaunch('exec')).toBe(`codex${inputArgs} ${quote('--')} ${quote('exec')}`)
      // `--image` takes 1.. values, so without `--` it also swallows the prompt.
      expect(codexLaunch('exec', undefined, '-i a.png')).toBe(
        `codex${inputArgs} ${quote('-i')} ${quote('a.png')} ${quote('--')} ${quote('exec')}`
      )
    })

    it('adds no second `--` when the override already ends Codex options', () => {
      expect(codexLaunch('fix it', 'codex --')).toBe(`codex -- ${quote('fix it')}`)
    })

    it('ignores a wrapper `--` before codex', () => {
      expect(codexLaunch('- [ ] add tests', 'mise exec -- codex')).toBe(
        `mise exec -- codex ${quote('--')} ${quote('- [ ] add tests')}`
      )
    })
  })

  it('adds no separator when a Claude override wrapper is not claude itself', () => {
    // Happy appends `--settings <hooks.json>` after the forwarded args.
    expect(promptLaunch('--disallowedTools Agent', 'posix', 'claude', 'happy')).toBe(
      "happy '--disallowedTools' 'Agent' 'Reply OK'"
    )
  })
})

describe('PowerShell typographic single quotes (#57253)', () => {
  it('reads a doubled typographic quote inside a single-quoted literal as one', () => {
    const parsed = tokenizeStartupCommand(
      "'Bob\u2019\u2019s \u2018\u2018x\u201A\u201A\u201B\u201B'",
      'powershell'
    )
    expect(parsed.ok && parsed.tokens).toEqual(['Bob\u2019s \u2018x\u201A\u201B'])
  })
})

describe('argv reserved prompts', () => {
  // mcode 0.8.3 runs `mcode -- logout` as its logout command but opens the TUI for `mcode -- 'logout '`.
  it.each([
    ['logout', "mcode '--' 'logout '"],
    ['update', "mcode '--' 'update '"],
    ['logout now', "mcode '--' 'logout now'"]
  ])('%s', (prompt, launchCommand) => {
    const plan = buildAgentStartupPlan({
      agent: 'minimax-code',
      prompt,
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix'
    })
    expect(plan?.launchCommand).toBe(launchCommand)
    expect(plan?.followupPrompt).toBeNull()
  })
})

describe('Windows PTY startup-command control-byte handling', () => {
  const allAgents = Object.keys(TUI_AGENT_CONFIG).filter((key): key is TuiAgent =>
    Object.hasOwn(TUI_AGENT_CONFIG, key)
  )

  it.each([
    'first line\nsecond line',
    'first line\r\nsecond line',
    'first line\rsecond line',
    'fix bug\x03continue',
    'fix bug\x1b[201~continue',
    'fix bug\x15continue',
    'fix bug\x08\x7fcontinue'
  ])('keeps raw C0/DEL bytes out of cmd and PowerShell launchCommand: %j', (prompt) => {
    for (const shell of ['cmd', 'powershell'] as const) {
      for (const agent of allAgents) {
        const plan = buildAgentStartupPlan({
          agent,
          prompt,
          cmdOverrides: {},
          platform: 'win32',
          shell
        })
        expect(plan, `expected startup plan for ${agent} (${shell})`).not.toBeNull()
        expect(
          hasControlByte(plan!.launchCommand),
          `${agent} (${shell}) launchCommand must not contain raw C0/DEL bytes`
        ).toBe(false)

        const draftPlan = buildAgentDraftLaunchPlan({
          agent,
          draft: prompt,
          cmdOverrides: {},
          platform: 'win32',
          shell
        })
        if (draftPlan) {
          expect(
            hasControlByte(draftPlan.launchCommand),
            `${agent} (${shell}) draft launchCommand must not contain raw C0/DEL bytes`
          ).toBe(false)
        }
      }
    }
  })

  it('keeps PowerShell TAB and multiline prompts inline via backtick escapes and round-trips cleanly', () => {
    const prompt = 'func main() {\n\tfmt.Println("$HOME")\n}'
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell'
    })
    expect(plan?.launchCommand).toBe('claude \'--\' "func main() {`n`tfmt.Println(`"`$HOME`")`n}"')
    expect(plan?.followupPrompt).toBeNull()
    expect(hasControlByte(plan!.launchCommand)).toBe(false)
    const parsed = tokenizeStartupCommand(plan!.launchCommand, 'powershell')
    expect(parsed.ok && parsed.tokens).toEqual(['claude', '--', prompt])
    expect(parsed.ok && parsed.spans.every((span) => !span.divergesFromShell)).toBe(true)
  })

  it('strips embedded bracketed-paste end markers inside bracketed paste submissions', () => {
    const submitted = buildStartupCommandSubmission("claude '--' 'a\x1b[201~\nb'", {
      bracketedPasteSafe: true
    })
    expect(submitted.startsWith('\x1b[200~')).toBe(true)
    expect(submitted.endsWith('\x1b[201~\r')).toBe(true)
    const inner = submitted.slice('\x1b[200~'.length, -'\x1b[201~\r'.length)
    expect(inner).not.toContain('\x1b[201~')
  })
})
