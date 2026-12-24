import { describe, expect, it } from 'vitest'
import { buildAgentDraftLaunchPlan, buildAgentStartupPlan } from './tui-agent-startup'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { withCodexStartupImageCommand } from './codex-startup-image-command'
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

  it.each<[AgentStartupShell, string]>([
    ['posix', "opencode run '--' 'Reply OK'"],
    ['powershell', "opencode run '--' 'Reply OK'"],
    ['cmd', 'opencode run "--" "Reply OK"']
  ])('quotes the OpenCode run separator on %s so a .ps1 shim forwards it', (shell, launch) => {
    expect(promptLaunch('', shell, 'opencode', 'opencode run')).toBe(launch)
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

  it('adds no second `--` when the override already ends Cursor Agent options', () => {
    expect(promptLaunch('', 'posix', 'cursor', 'cursor-agent --')).toBe(
      "cursor-agent -- 'Reply OK'"
    )
  })

  it.each<[TuiAgent, string]>([
    ['codebuddy', "codebuddy '--' '- [ ] fix the failing tests'"],
    ['openclaude', "openclaude '--' '- [ ] fix the failing tests'"],
    ['command-code', "command-code --trust '--' '- [ ] fix the failing tests'"],
    ['cursor', "cursor-agent '--' '- [ ] fix the failing tests'"],
    ['omp', "omp --config \"$ORCA_OMP_FRESH_CONFIG\" '--' '- [ ] fix the failing tests'"],
    ['pi', "pi '--' '- [ ] fix the failing tests'"]
  ])('separates a dash-leading %s prompt', (agent, launchTail) => {
    const launch = buildAgentStartupPlan({
      agent,
      prompt: '- [ ] fix the failing tests',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix'
    })?.launchCommand
    expect(launch?.slice(-launchTail.length)).toBe(launchTail)
  })

  it.each(['fix the failing tests', 'Reply OK'])(
    'keeps a plain Pi prompt without `--`, which Pi 0.84.2 and older read as a flag (%s)',
    (prompt) => {
      const launch = buildAgentStartupPlan({
        agent: 'pi',
        prompt,
        cmdOverrides: {},
        platform: 'darwin',
        shell: 'posix'
      })?.launchCommand
      expect(launch?.endsWith(`pi '${prompt}'`)).toBe(true)
    }
  )

  it('still separates a `--word` Pi prompt', () => {
    const launch = buildAgentStartupPlan({
      agent: 'pi',
      prompt: '--help me fix this',
      cmdOverrides: {},
      platform: 'darwin',
      shell: 'posix'
    })?.launchCommand
    expect(launch?.endsWith("pi '--' '--help me fix this'")).toBe(true)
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
    expect(plan?.launchCommand).toBe('claude \'--\' "func main() {`n`tfmt.Println(""`$HOME"")`n}"')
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

  it('adds the call operator after the Codex terminal input args, which skip a line with `&`', () => {
    const head = "'/opt/Codex App/codex'"
    const plan = buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: { codex: head },
      platform: 'darwin',
      shell: 'powershell'
    })
    expect(plan?.launchCommand).toBe(`& ${head} '-c' 'disable_paste_burst=true'`)
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-1' },
      cmdOverrides: {},
      platform: 'win32',
      agentHostPlatform: 'linux',
      shell: 'powershell',
      agentCommand: head
    })!.launchCommand
    expect(resumed.startsWith(`& ${head} '-c' 'disable_paste_burst=true' `)).toBe(true)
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

  it('resumes a recorded quoted head without a second call operator from the Codex image wrapper', () => {
    const resumed = buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-1' },
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell',
      agentCommand: '"C:\\Program Files\\codex\\codex.exe"'
    })!.launchCommand
    expect(resumed).toMatch(/^& "C:\\Program Files\\codex\\codex\.exe" .*'thread-1'$/)
    expect(withCodexStartupImageCommand(resumed, 'powershell')).toContain(
      'try { & "C:\\Program Files\\codex\\codex.exe" '
    )
  })

  it.each(['', '& '])(
    'keeps one call operator through the Hermes query and OMP fresh wrappers (prefix %j)',
    (prefix) => {
      const hermes = buildAgentStartupPlan({
        agent: 'hermes',
        prompt: 'hi',
        cmdOverrides: { hermes: `${prefix}"C:\\Program Files\\Hermes\\hermes.exe"` },
        platform: 'win32',
        shell: 'powershell'
      })!.launchCommand
      const script = Buffer.from(hermes.split(' ').at(-1)!, 'base64').toString('utf16le')
      expect(script).toContain(`; & 'C:\\Program Files\\Hermes\\hermes.exe' 'chat'`)
      expect(
        launch('powershell', `${prefix}"C:\\Program Files\\omp\\omp.exe"`, 'omp')?.launchCommand
      ).toContain('{ & "C:\\Program Files\\omp\\omp.exe" --config "$env:ORCA_OMP_FRESH_CONFIG" }')
    }
  )
})

describe('antigravity Agent View on Start suppression', () => {
  const build = (opts: {
    shell: AgentStartupShell
    agentArgs?: string
    cmdOverride?: string
    prompt?: string
    pastesPromptAfterStart?: boolean
  }) =>
    buildAgentStartupPlan({
      agent: 'antigravity',
      prompt: opts.prompt ?? '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: opts.cmdOverride ? { antigravity: opts.cmdOverride } : {},
      platform: opts.shell === 'posix' ? 'darwin' : 'win32',
      shell: opts.shell,
      agentArgs: opts.agentArgs,
      antigravityAgentViewOnStart: true,
      pastesPromptAfterStart: opts.pastesPromptAfterStart ?? true
    })!

  it('adds launch-only --settings before -- only when Orca pastes after start', () => {
    const posix = build({ shell: 'posix', agentArgs: '--mode auto -- --extra' })
    expect(posix.launchCommand).toBe(
      `agy '--mode' 'auto' '--settings' '{"agentViewOnStart":false}' '--' '--extra'`
    )
    expect(posix.launchConfig.agentCommand).toBe("agy '--mode' 'auto' '--' '--extra'")
    expect(posix.launchConfig.agentArgs).toBe('--mode auto -- --extra')

    expect(
      build({ shell: 'posix', prompt: 'fix it', pastesPromptAfterStart: false }).launchCommand
    ).toBe(`agy --prompt-interactive 'fix it'`)
  })

  it('leaves cmd and PowerShell argv untouched', () => {
    expect(build({ shell: 'powershell' }).launchCommand).toBe('agy')
    expect(build({ shell: 'cmd' }).launchCommand).toBe('agy')
  })

  it('leaves a user --settings alone and adds no flag when the override ends with agy -- or passes --settings', () => {
    expect(
      build({ shell: 'posix', agentArgs: `--settings '{"notifications":false}'` }).launchCommand
    ).toBe(`agy '--settings' '{"notifications":false}'`)
    expect(build({ shell: 'posix', agentArgs: '--settings /tmp/custom.json' }).launchCommand).toBe(
      `agy '--settings' '/tmp/custom.json'`
    )
    expect(
      build({ shell: 'posix', cmdOverride: 'agy --settings /tmp/override.json' }).launchCommand
    ).toBe('agy --settings /tmp/override.json')
    expect(build({ shell: 'posix', cmdOverride: 'agy --' }).launchCommand).toBe('agy --')
    expect(build({ shell: 'posix', cmdOverride: 'mise exec -- agy --' }).launchCommand).toBe(
      'mise exec -- agy --'
    )
  })
})

describe('Kimi launch model and effort (#79733)', () => {
  it('replaces a saved model, sends effort by env, and keeps that effort on resume', () => {
    const plan = buildAgentStartupPlan({
      agent: 'kimi',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell',
      agentArgs: '-m kimi-code/k3 --skills-dir -mine',
      agentEnv: { KIMI_CODE_HOME: 'C:/kimi' },
      sessionOptions: {
        model: 'kimi-code/k3.1-pro',
        effort: 'max',
        permissionMode: 'full-access'
      },
      sessionOptionsOverrideAgentArgs: true,
      suppressStartupUpdatePrompt: true
    })!
    expect(plan.launchCommand).toBe(
      "kimi '--skills-dir' '-mine' '--model' 'kimi-code/k3.1-pro' '--auto'"
    )
    expect(plan.env).toEqual({
      KIMI_CODE_HOME: 'C:/kimi',
      KIMI_CODE_NO_AUTO_UPDATE: '1',
      KIMI_CLI_NO_AUTO_UPDATE: '1',
      KIMI_MODEL_THINKING_EFFORT: 'max'
    })

    const resume = (sessionOptions?: Record<string, string>) =>
      buildAgentResumeStartupPlan({
        agent: 'kimi',
        providerSession: { key: 'session_id', id: 'session_1' },
        cmdOverrides: {},
        platform: 'win32',
        shell: 'powershell',
        ...plan.launchConfig,
        ...(sessionOptions ? { sessionOptions, sessionOptionsOverrideRecordedCommand: true } : {})
      })!
    expect(resume().launchCommand).toBe(
      "kimi '--skills-dir' '-mine' '--auto' '--session' 'session_1'"
    )
    expect(resume().env).toMatchObject({ KIMI_MODEL_THINKING_EFFORT: 'max' })
    expect(resume({ model: 'kimi-code/k3', effort: 'low' }).env).toMatchObject({
      KIMI_MODEL_THINKING_EFFORT: 'low'
    })
  })
})
