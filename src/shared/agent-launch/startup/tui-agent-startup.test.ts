import { describe, expect, it } from 'vitest'
import { buildAgentDraftLaunchPlan, buildAgentStartupPlan } from './tui-agent-startup'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'
import { hasControlByte } from '../../shell/launch/startup-command-submission'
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
})

describe('dash-leading first messages across agents and shells', () => {
  const dashPrompt = '- [ ] fix "login"'
  const plainPrompt = 'fix the tests'

  it.each<{
    label: string
    agent: TuiAgent
    shell: AgentStartupShell
    draft?: true
    cmdOverride?: string
    dashLine: string
    plainLine: string
    expectedDashTail: readonly string[]
  }>([
    {
      label: 'gemini (posix)',
      agent: 'gemini',
      shell: 'posix',
      dashLine: `gemini '--prompt-interactive=- [ ] fix "login"'`,
      plainLine: "gemini --prompt-interactive 'fix the tests'",
      expectedDashTail: [`--prompt-interactive=${dashPrompt}`]
    },
    {
      label: 'gemini (powershell)',
      agent: 'gemini',
      shell: 'powershell',
      dashLine: `gemini '--prompt-interactive=- [ ] fix "login"'`,
      plainLine: "gemini --prompt-interactive 'fix the tests'",
      expectedDashTail: [`--prompt-interactive=${dashPrompt}`]
    },
    {
      label: 'gemini (cmd)',
      agent: 'gemini',
      shell: 'cmd',
      dashLine: 'gemini "--prompt-interactive=- [ ] fix ""login"""',
      plainLine: 'gemini --prompt-interactive "fix the tests"',
      expectedDashTail: [`--prompt-interactive=${dashPrompt}`]
    },
    {
      label: 'qoder (posix)',
      agent: 'qoder',
      shell: 'posix',
      dashLine: `qodercli '--prompt-interactive=- [ ] fix "login"'`,
      plainLine: "qodercli --prompt-interactive 'fix the tests'",
      expectedDashTail: [`--prompt-interactive=${dashPrompt}`]
    },
    {
      label: 'qoder-cn (powershell)',
      agent: 'qoder-cn',
      shell: 'powershell',
      dashLine: `qoderclicn '--prompt-interactive=- [ ] fix "login"'`,
      plainLine: "qoderclicn --prompt-interactive 'fix the tests'",
      expectedDashTail: [`--prompt-interactive=${dashPrompt}`]
    },
    {
      label: 'copilot (posix)',
      agent: 'copilot',
      shell: 'posix',
      dashLine: `copilot '-i=- [ ] fix "login"'`,
      plainLine: "copilot -i 'fix the tests'",
      expectedDashTail: [`-i=${dashPrompt}`]
    },
    {
      label: 'copilot (powershell)',
      agent: 'copilot',
      shell: 'powershell',
      dashLine: `copilot '-i=- [ ] fix "login"'`,
      plainLine: "copilot -i 'fix the tests'",
      expectedDashTail: [`-i=${dashPrompt}`]
    },
    {
      label: 'copilot (cmd)',
      agent: 'copilot',
      shell: 'cmd',
      dashLine: 'copilot "-i=- [ ] fix ""login"""',
      plainLine: 'copilot -i "fix the tests"',
      expectedDashTail: [`-i=${dashPrompt}`]
    },
    {
      label: 'antigravity (posix)',
      agent: 'antigravity',
      shell: 'posix',
      dashLine: `agy --prompt-interactive ' - [ ] fix "login"'`,
      plainLine: "agy --prompt-interactive 'fix the tests'",
      expectedDashTail: ['--prompt-interactive', ` ${dashPrompt}`]
    },
    {
      label: 'antigravity (powershell)',
      agent: 'antigravity',
      shell: 'powershell',
      dashLine: `agy --prompt-interactive ' - [ ] fix "login"'`,
      plainLine: "agy --prompt-interactive 'fix the tests'",
      expectedDashTail: ['--prompt-interactive', ` ${dashPrompt}`]
    },
    {
      label: 'antigravity (cmd)',
      agent: 'antigravity',
      shell: 'cmd',
      dashLine: 'agy --prompt-interactive " - [ ] fix ""login"""',
      plainLine: 'agy --prompt-interactive "fix the tests"',
      expectedDashTail: ['--prompt-interactive', ` ${dashPrompt}`]
    },
    {
      label: 'droid (posix)',
      agent: 'droid',
      shell: 'posix',
      dashLine: `droid '--' '- [ ] fix "login"'`,
      plainLine: "droid 'fix the tests'",
      expectedDashTail: ['--', dashPrompt]
    },
    {
      label: 'droid (powershell)',
      agent: 'droid',
      shell: 'powershell',
      dashLine: `droid '--' '- [ ] fix "login"'`,
      plainLine: "droid 'fix the tests'",
      expectedDashTail: ['--', dashPrompt]
    },
    {
      label: 'droid (cmd)',
      agent: 'droid',
      shell: 'cmd',
      dashLine: 'droid "--" "- [ ] fix ""login"""',
      plainLine: 'droid "fix the tests"',
      expectedDashTail: ['--', dashPrompt]
    },
    {
      label: 'claude draft (posix)',
      agent: 'claude',
      shell: 'posix',
      draft: true,
      dashLine: `claude '--prefill=- [ ] fix "login"'`,
      plainLine: "claude --prefill 'fix the tests'",
      expectedDashTail: [`--prefill=${dashPrompt}`]
    },
    {
      label: 'claude draft (powershell)',
      agent: 'claude',
      shell: 'powershell',
      draft: true,
      dashLine: `claude '--prefill=- [ ] fix "login"'`,
      plainLine: "claude --prefill 'fix the tests'",
      expectedDashTail: [`--prefill=${dashPrompt}`]
    },
    {
      label: 'openclaude draft (cmd)',
      agent: 'openclaude',
      shell: 'cmd',
      draft: true,
      dashLine: 'openclaude "--prefill=- [ ] fix ""login"""',
      plainLine: 'openclaude --prefill "fix the tests"',
      expectedDashTail: [`--prefill=${dashPrompt}`]
    },
    {
      label: 'claude wrapper override (posix)',
      agent: 'claude',
      shell: 'posix',
      cmdOverride: 'happy',
      dashLine: `happy ' - [ ] fix "login"'`,
      plainLine: "happy 'fix the tests'",
      expectedDashTail: [` ${dashPrompt}`]
    },
    {
      label: 'claude wrapper override (powershell)',
      agent: 'claude',
      shell: 'powershell',
      cmdOverride: 'happy',
      dashLine: `happy ' - [ ] fix "login"'`,
      plainLine: "happy 'fix the tests'",
      expectedDashTail: [` ${dashPrompt}`]
    },
    {
      label: 'claude wrapper override (cmd)',
      agent: 'claude',
      shell: 'cmd',
      cmdOverride: 'happy',
      dashLine: 'happy " - [ ] fix ""login"""',
      plainLine: 'happy "fix the tests"',
      expectedDashTail: [` ${dashPrompt}`]
    }
  ])(
    '$label delivers a dash-leading message as text and keeps plain messages identical',
    ({ agent, shell, draft, cmdOverride, dashLine, plainLine, expectedDashTail }) => {
      const platform = shell === 'posix' ? 'darwin' : 'win32'
      const cmdOverrides = cmdOverride ? { [agent]: cmdOverride } : {}
      const dashPlan = draft
        ? buildAgentDraftLaunchPlan({ agent, draft: dashPrompt, cmdOverrides, platform, shell })
        : buildAgentStartupPlan({ agent, prompt: dashPrompt, cmdOverrides, platform, shell })
      const plainPlan = draft
        ? buildAgentDraftLaunchPlan({ agent, draft: plainPrompt, cmdOverrides, platform, shell })
        : buildAgentStartupPlan({ agent, prompt: plainPrompt, cmdOverrides, platform, shell })
      expect(dashPlan?.launchCommand).toBe(dashLine)
      expect(plainPlan?.launchCommand).toBe(plainLine)
      const parsed = tokenizeStartupCommand(dashPlan!.launchCommand, shell)
      expect(parsed.ok && parsed.tokens.slice(-expectedDashTail.length)).toEqual(expectedDashTail)
    }
  )

  it('leaves no non-flag-prompt agent passing a bare dash-leading prompt token', () => {
    const allAgents = Object.keys(TUI_AGENT_CONFIG).filter(
      (key): key is TuiAgent =>
        Object.hasOwn(TUI_AGENT_CONFIG, key) &&
        TUI_AGENT_CONFIG[key as TuiAgent].promptInjectionMode !== 'flag-prompt'
    )
    for (const shell of ['posix', 'powershell', 'cmd'] as const) {
      const platform = shell === 'posix' ? 'darwin' : 'win32'
      for (const agent of allAgents) {
        const plan = buildAgentStartupPlan({
          agent,
          prompt: '--help me',
          cmdOverrides: {},
          platform,
          shell
        })
        expect(plan, `${agent} (${shell})`).not.toBeNull()
        if (
          plan!.followupPrompt !== null ||
          TUI_AGENT_CONFIG[agent].promptInjectionMode === 'hermes-query'
        ) {
          continue
        }
        const parsed = tokenizeStartupCommand(plan!.launchCommand, shell)
        expect(parsed.ok, `${agent} (${shell}): ${plan!.launchCommand}`).toBe(true)
        if (!parsed.ok) {
          continue
        }
        const { tokens } = parsed
        const bareIndex = tokens.findIndex((token) => token.startsWith('--help me'))
        const safe =
          bareIndex !== -1
            ? tokens[bareIndex - 1] === '--'
            : tokens.some((token) => token.includes('=--help me') || token === ' --help me')
        expect(safe, `${agent} (${shell}): ${JSON.stringify(tokens)}`).toBe(true)
      }
    }
  })
})

describe('home folder in typed arguments', () => {
  it.each([
    ['--add-dir ~/notes', 'posix', "claude '--add-dir' ~/'notes' '--' 'Reply OK'"],
    ["--add-dir ~/'My Notes'", 'posix', "claude '--add-dir' ~/'My Notes' '--' 'Reply OK'"],
    ["--name '~/Work Log'", 'posix', "claude '--name' '~/Work Log' '--' 'Reply OK'"],
    ['--add-dir ~/notes', 'powershell', "claude '--add-dir' '~/notes' '--' 'Reply OK'"]
  ] as const)('%s in %s', (agentArgs, shell, launchCommand) => {
    expect(promptLaunch(agentArgs, shell)).toBe(launchCommand)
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

describe('backslashes in POSIX double quotes', () => {
  it.each([
    [String.raw`"In German.\nShort."`, String.raw`In German.\nShort.`],
    [String.raw`"\.env$"`, String.raw`\.env$`],
    [String.raw`"\$5 \"x\" \\"`, '$5 "x" \\']
  ])('%s', (typed, word) => {
    const parsed = tokenizeStartupCommand(typed, 'posix')
    expect(parsed).toMatchObject({
      ok: true,
      tokens: [word],
      spans: [{ divergesFromShell: false }]
    })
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

  // Pi 1.12.0 opens `@README.md summarize it` as a file and exits, and runs `pi update` as its updater.
  it.each([
    ['@README.md summarize it', 'posix', "pi ' @README.md summarize it'"],
    ['@README.md summarize it', 'powershell', "pi ' @README.md summarize it'"],
    ['@README.md summarize it', 'cmd', 'pi " @README.md summarize it"'],
    ['  \n@alice login is broken', 'posix', "pi ' @alice login is broken'"],
    ['see @README.md', 'posix', "pi 'see @README.md'"],
    ['update', 'posix', "pi 'update '"],
    ['update the docs', 'posix', "pi 'update the docs'"]
  ] as const)('keeps the Pi message %j a message in %s', (prompt, shell, launchCommand) => {
    const plan = buildAgentStartupPlan({
      agent: 'pi',
      prompt,
      cmdOverrides: {},
      platform: shell === 'posix' ? 'darwin' : 'win32',
      shell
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
    expect(plan?.launchCommand).toBe('claude \'--\' "func main() {`n`tfmt.Println(""`$HOME"")`n}"')
    expect(plan?.followupPrompt).toBeNull()
    expect(hasControlByte(plan!.launchCommand)).toBe(false)
    const parsed = tokenizeStartupCommand(plan!.launchCommand, 'powershell')
    expect(parsed.ok && parsed.tokens).toEqual(['claude', '--', prompt])
    expect(parsed.ok && parsed.spans.every((span) => !span.divergesFromShell)).toBe(true)
  })
})

describe('quoted executable override head (#62791)', () => {
  const quoted = '"C:\\Program Files\\Vendor\\agent.exe" --model fast'
  const launch = (shell: AgentStartupShell, override: string, agent: TuiAgent = 'claude') =>
    buildAgentStartupPlan({
      agent,
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { [agent]: override },
      platform: shell === 'posix' ? 'darwin' : 'win32',
      shell
    })

  it('runs a quoted PowerShell head through the call operator and keeps the record shell-neutral', () => {
    for (const override of [quoted, "'C:\\Program Files\\Vendor\\agent.exe' --model fast"]) {
      const plan = launch('powershell', override)
      expect(plan?.launchCommand).toBe(`& ${override}`)
      expect(plan?.launchConfig.agentCommand).toBe(override)
    }
    const resume = (shell: AgentStartupShell) =>
      buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'abc' },
        cmdOverrides: {},
        platform: 'win32',
        shell,
        agentCommand: launch('powershell', quoted)!.launchConfig.agentCommand
      })!
    expect(resume('powershell').launchCommand).toMatch(/^& "C:\\Program Files/)
    expect(resume('powershell').launchConfig.agentCommand).toBe(quoted)
    expect(resume('cmd').launchCommand).toMatch(/^"C:\\Program Files/)
  })

  it('adds the call operator only for an explicit PowerShell shell', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { claude: quoted },
      platform: 'win32'
    })
    expect(plan?.launchCommand).toBe(quoted)
    const draft = (shell?: AgentStartupShell) =>
      buildAgentDraftLaunchPlan({
        agent: 'claude',
        draft: 'hi',
        cmdOverrides: { claude: quoted },
        platform: 'win32',
        shell
      })?.launchCommand
    expect(draft()).toMatch(/^"C:\\Program Files/)
    expect(draft('powershell')).toMatch(/^& "C:\\Program Files/)
  })

  it('leaves explicit call operators, bare heads, cmd and POSIX shells unchanged', () => {
    for (const [shell, override] of [
      ['powershell', `& ${quoted}`],
      ['powershell', 'C:\\Tools\\agent.exe --model fast'],
      ['cmd', quoted],
      ['posix', "'/opt/Vendor App/agent' --model fast"]
    ] as const) {
      expect(launch(shell, override)?.launchCommand).toBe(override)
    }
  })
})
