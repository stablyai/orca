import { describe, expect, it } from 'vitest'
import { buildAgentDraftLaunchPlan, buildAgentStartupPlan } from './tui-agent-startup'
import { buildCustomTerminalStartupPlan } from './custom-terminal-startup'
import type { CustomTerminalAgent } from '../catalog/custom-terminal-agent'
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

function expectedPsCustomLine(literalArgs: string): string {
  return `& { $p = 'my-agent'; $t = @(${literalArgs}); $c = Get-Command $p -ErrorAction SilentlyContinue | Select-Object -First 1; $s = $c -and ($c.CommandType -in @('Function','Cmdlet','Alias') -or ($c.Source -like '*.ps1' -and -not [IO.File]::Exists([IO.Path]::ChangeExtension($c.Source, '.cmd')))); $a = if ($s) { $t } else { @(__OrcaEscapeNativeArgs $p $t) }; & $p @a }`
}

describe('buildCustomTerminalStartupPlan', () => {
  it('quotes posix argv prompt and clones env without inlining env into the command', () => {
    const entry: CustomTerminalAgent = {
      id: 'custom-terminal:alpha',
      label: 'Wrapper',
      command: '"/opt/my tools/wrapper"',
      args: '--profile work',
      promptInjectionMode: 'argv',
      env: { TEAM_HOME: '/tmp/home' }
    }
    const plan = buildCustomTerminalStartupPlan({
      entry,
      prompt: "it's ready",
      platform: 'linux',
      shell: 'posix'
    })
    if (!plan.ok) {
      throw new Error(plan.error)
    }
    expect(plan.command).toBe(`'/opt/my tools/wrapper' '--profile' 'work' 'it'"'"'s ready'`)
    expect(plan.command).not.toContain('TEAM_HOME=')
    expect(plan.command).not.toContain('--dangerously-skip-permissions')
    expect(plan.env).toEqual({ TEAM_HOME: '/tmp/home' })
    if (plan.env) {
      plan.env.TEAM_HOME = '/changed'
    }
    expect(entry.env?.TEAM_HOME).toBe('/tmp/home')
  })

  it('keeps -- before --prompt-interactive so the wrapper forwards the flag after its terminator', () => {
    const plan = buildCustomTerminalStartupPlan({
      entry: {
        id: 'custom-terminal:alpha',
        label: 'Wrapper',
        command: 'my-wrapper',
        args: '--',
        promptInjectionMode: 'flag-prompt-interactive'
      },
      prompt: 'fix bug',
      platform: 'linux',
      shell: 'posix'
    })
    expect(plan).toEqual({
      ok: true,
      command: `'my-wrapper' '--' --prompt-interactive 'fix bug'`
    })
  })

  it('quotes executable per shell including cmd single-quote input and refuses control bytes everywhere', () => {
    const psPath = buildCustomTerminalStartupPlan({
      entry: {
        id: 'custom-terminal:alpha',
        label: 'Wrapper',
        command: '"C:\\Program Files\\my tools\\agent.exe"',
        promptInjectionMode: 'argv'
      },
      platform: 'win32',
      shell: 'powershell'
    })
    expect(psPath).toEqual({ ok: true, command: "& 'C:\\Program Files\\my tools\\agent.exe'" })

    const cmdPath = buildCustomTerminalStartupPlan({
      entry: {
        id: 'custom-terminal:alpha',
        label: 'Wrapper',
        command: "'C:\\Program Files\\agent.exe'",
        promptInjectionMode: 'argv'
      },
      platform: 'win32',
      shell: 'cmd'
    })
    expect(cmdPath).toEqual({ ok: true, command: `"C:\\Program Files\\agent.exe"` })

    for (const [shell, platform] of [
      ['powershell', 'win32'],
      ['cmd', 'win32'],
      ['posix', 'linux']
    ] as const) {
      const refused = buildCustomTerminalStartupPlan({
        entry: {
          id: 'custom-terminal:alpha',
          label: 'Wrapper',
          command: 'my-wrapper',
          promptInjectionMode: 'argv'
        },
        prompt: 'a\x03b',
        platform,
        shell
      })
      expect(refused.ok).toBe(false)
    }
  })

  it('routes PowerShell native tokens through __OrcaEscapeNativeArgs and guards tabs on POSIX lines', () => {
    const base = {
      id: 'custom-terminal:ps',
      label: 'Wrapper',
      command: 'my-agent',
      promptInjectionMode: 'argv' as const
    }
    expect(
      buildCustomTerminalStartupPlan({
        entry: base,
        prompt: 'say "hello"',
        platform: 'win32',
        shell: 'powershell'
      })
    ).toEqual({ ok: true, command: expectedPsCustomLine(`'say "hello"'`) })
    expect(
      buildCustomTerminalStartupPlan({
        entry: base,
        prompt: '"hello world"',
        platform: 'win32',
        shell: 'powershell'
      })
    ).toEqual({ ok: true, command: expectedPsCustomLine(`'"hello world"'`) })
    expect(
      buildCustomTerminalStartupPlan({
        entry: { ...base, args: `--json '{"a":"b"}'` },
        platform: 'win32',
        shell: 'powershell'
      })
    ).toEqual({ ok: true, command: expectedPsCustomLine(`'--json', '{"a":"b"}'`) })
    expect(
      buildCustomTerminalStartupPlan({
        entry: { ...base, promptInjectionMode: 'flag-prompt-interactive' },
        prompt: 'say "hi"',
        platform: 'win32',
        shell: 'powershell'
      })
    ).toEqual({ ok: true, command: expectedPsCustomLine(`'--prompt-interactive', 'say "hi"'`) })

    expect(
      buildCustomTerminalStartupPlan({
        entry: base,
        prompt: 'line1\nline2',
        platform: 'linux',
        shell: 'posix'
      })
    ).toEqual({ ok: true, command: `'my-agent' 'line1\nline2'` })
    expect(
      buildCustomTerminalStartupPlan({
        entry: base,
        prompt: 'line1\nline2',
        platform: 'win32',
        shell: 'powershell'
      })
    ).toEqual({ ok: true, command: expectedPsCustomLine('"line1`nline2"') })

    const cmdTooLong = buildCustomTerminalStartupPlan({
      entry: base,
      prompt: 'x'.repeat(9000),
      platform: 'win32',
      shell: 'cmd'
    })
    expect(cmdTooLong.ok).toBe(false)
    if (!cmdTooLong.ok) {
      expect(cmdTooLong.error).toContain('8,191')
    }
    expect(
      buildCustomTerminalStartupPlan({
        entry: base,
        prompt: 'x'.repeat(9000),
        platform: 'win32',
        shell: 'powershell'
      }).ok
    ).toBe(true)

    const tabPosix = buildCustomTerminalStartupPlan({
      entry: base,
      prompt: 'hello\tworld',
      platform: 'linux',
      shell: 'posix'
    })
    expect(tabPosix.ok).toBe(false)
    if (!tabPosix.ok) {
      expect(tabPosix.error).toContain('Tab')
    }

    const cmdMulti = buildCustomTerminalStartupPlan({
      entry: base,
      prompt: 'line1\nline2',
      platform: 'win32',
      shell: 'cmd'
    })
    expect(cmdMulti.ok).toBe(false)
    if (!cmdMulti.ok) {
      expect(cmdMulti.error).toContain('Newlines')
    }
  })

  it('rejects unclosed quote in Arguments before launching', () => {
    const plan = buildCustomTerminalStartupPlan({
      entry: {
        id: 'custom-terminal:alpha',
        label: 'Wrapper',
        command: 'my-wrapper',
        args: '--foo "unterminated',
        promptInjectionMode: 'argv'
      },
      platform: 'linux',
      shell: 'posix'
    })
    expect(plan.ok).toBe(false)
    if (!plan.ok) {
      expect(plan.error).toContain('Arguments are invalid')
    }
  })
})
