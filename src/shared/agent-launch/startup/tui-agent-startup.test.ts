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

describe('dash-leading first messages and drafts (#103796)', () => {
  const shells = ['posix', 'powershell', 'cmd'] as const
  const quote = (value: string, shell: AgentStartupShell) =>
    shell === 'cmd' ? `"${value}"` : `'${value}'`

  // [label, agent, kind, prefixTokens, padsDash, override?, agentArgs?]
  const rows: readonly [
    string,
    TuiAgent,
    'prompt' | 'draft',
    readonly string[],
    boolean,
    string?,
    string?
  ][] = [
    ['gemini', 'gemini', 'prompt', ['gemini', '--prompt-interactive'], true],
    ['antigravity', 'antigravity', 'prompt', ['agy', '--prompt-interactive'], true],
    ['qoder', 'qoder', 'prompt', ['qodercli', '--prompt-interactive'], true],
    ['qoder-cn', 'qoder-cn', 'prompt', ['qoderclicn', '--prompt-interactive'], true],
    ['copilot', 'copilot', 'prompt', ['copilot', '-i'], true],
    ['droid', 'droid', 'prompt', ['droid'], true],
    ['claude wrapped', 'claude', 'prompt', ['happy'], true, 'happy'],
    ['claude draft', 'claude', 'draft', ['claude', '--prefill'], true],
    ['openclaude draft', 'openclaude', 'draft', ['openclaude', '--prefill'], true],
    ['claude direct', 'claude', 'prompt', ['claude', '--'], false],
    ['claude explicit --', 'claude', 'prompt', ['claude', '--'], false, undefined, '--'],
    ['opencode', 'opencode', 'prompt', ['opencode', '--prompt'], false]
  ]

  it.each(rows.flatMap((row) => shells.map((shell) => [row[0], shell, row] as const)))(
    '%s in %s',
    (_label, shell, [, agent, kind, prefix, padsDash, override, agentArgs]) => {
      const base = {
        agent,
        cmdOverrides: override ? { [agent]: override } : {},
        platform: (shell === 'posix' ? 'darwin' : 'win32') as NodeJS.Platform,
        shell,
        ...(agentArgs ? { agentArgs } : {})
      }
      for (const [input, trimmed] of [
        ['- [ ] fix tests', '- [ ] fix tests'],
        ['  \n--help', '--help'],
        ['Reply OK', 'Reply OK']
      ] as const) {
        const expected = padsDash && trimmed.startsWith('-') ? ` ${trimmed}` : trimmed
        const command =
          kind === 'draft'
            ? buildAgentDraftLaunchPlan({ ...base, draft: input })?.launchCommand
            : buildAgentStartupPlan({ ...base, prompt: input })?.launchCommand
        const expectedPrefix = prefix.map((token) => (token === '--' ? quote(token, shell) : token))
        expect(command).toBe(`${expectedPrefix.join(' ')} ${quote(expected, shell)}`)
        const parsed = tokenizeStartupCommand(command!, shell)
        expect(parsed.ok && parsed.tokens).toEqual([...prefix, expected])
      }
    }
  )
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
