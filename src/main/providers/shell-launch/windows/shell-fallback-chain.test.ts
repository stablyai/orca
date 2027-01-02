import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWindowsHostInteractiveLoginSpawn } from './windows-interactive-login-spawn'
import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { buildAgentStartupPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import { withFreshOmpLaunch } from '#shared/agent-launch/startup/omp-fresh-launch'
import {
  buildWindowsPowerShellSpawnAttempts,
  convertPowerShellStartupCommandToCmd,
  windowsAttemptStartupCommand
} from './shell-fallback-chain'

const resolveOptions = {
  platform: 'win32' as const,
  env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  isRealExecutable: () => true,
  listDirectory: () => [],
  readAppPaths: () => []
}

function attemptsFor(startupCommand: string) {
  return buildWindowsPowerShellSpawnAttempts({
    shellPath: 'powershell.exe',
    cwd: 'C:\\repo',
    defaultCwd: 'C:\\Users\\alice',
    startupCommand,
    resolveOptions
  })
}

describe('Windows PowerShell agent prompt quotes', () => {
  const powershellLines = (startupCommand: string, launchAgent?: TuiAgent) =>
    buildWindowsPowerShellSpawnAttempts({
      shellPath: 'pwsh.exe',
      cwd: 'C:\\repo',
      defaultCwd: 'C:\\Users\\alice',
      startupCommand,
      launchAgent,
      resolveOptions
    })
      .filter((attempt) => !attempt.shellPath.endsWith('cmd.exe'))
      .map((attempt) => [
        attempt.shellPath.split('\\').at(-1),
        attempt.startupCommand ?? startupCommand
      ])

  it.each<[TuiAgent, string, string]>([
    [
      'gemini',
      'gemini --prompt-interactive \'say "hi" now\'',
      `gemini --prompt-interactive 'say \\"hi\\" now'`
    ],
    [
      'antigravity',
      `agy --prompt-interactive 'rename "foo" to C:\\"bar"\\'`,
      `agy --prompt-interactive 'rename \\"foo\\" to C:\\\\\\"bar\\"\\\\'`
    ],
    [
      'codex',
      "& 'C:\\a b\\codex.exe' '--' 'in C:\\my dir\\'",
      `& 'C:\\a b\\codex.exe' '--' 'in C:\\my dir\\\\'`
    ],
    ['opencode', `opencode run '--' 'say "hi"'`, `opencode run '--' 'say \\"hi\\"'`],
    [
      'gemini',
      `gemini '--prompt-interactive=- say "hi"'`,
      `gemini '--prompt-interactive=- say \\"hi\\"'`
    ],
    ['gemini', `gemini '--prompt-interactive=-"a b"'`, `gemini '--prompt-interactive= -\\"a b\\"'`],
    ['copilot', `copilot '-i=- say "hi"'`, `copilot '-i=- say \\"hi\\"'`],
    ['openclaude', `openclaude '--prefill=- say "hi"'`, `openclaude '--prefill=- say \\"hi\\"'`],
    ['droid', `droid 'say "hi"'`, `droid 'say \\"hi\\"'`],
    ['droid', `droid '--' '- say "hi"'`, `droid '--' '- say \\"hi\\"'`],
    ['pi', `pi '"hello there"'`, `pi ' \\"hello there\\"'`],
    [
      'omp',
      withFreshOmpLaunch("& 'C:\\a b\\omp.exe'", 'powershell', ` '--' 'say "hi"'`),
      withFreshOmpLaunch("& 'C:\\a b\\omp.exe'", 'powershell', ` '--' 'say \\"hi\\"'`)
    ]
  ])('escapes the %s prompt only for Windows PowerShell 5.1', (agent, command, escaped) => {
    const lines = Object.fromEntries(powershellLines(command, agent))
    expect(lines['powershell.exe']).toBe(escaped)
    expect(lines['pwsh.exe']).toBe(command)
  })

  it.each<[string, string, TuiAgent | undefined]>([
    ['a prompt 5.1 already delivers', "gemini --prompt-interactive 'it''s $5 in C:\\x'", 'gemini'],
    ['an agent whose Orca wrapper escapes', `claude '--' 'say "hi"'`, 'claude'],
    [
      "a guarded launch of the pane's omp function",
      withFreshOmpLaunch('omp', 'powershell', ` '--' 'say "hi"'`),
      'omp'
    ],
    ['an override that may run that wrapper', `cx '--' 'say "hi"'`, 'codex'],
    ['a script that may run that wrapper', `& 'C:\\a b\\cx.ps1' '--' 'say "hi"'`, 'codex'],
    [
      'a PowerShell host that runs a script',
      `powershell.exe -File 'C:\\a b\\grok.ps1' '--' '"hello there"'`,
      'grok'
    ],
    [
      'a PowerShell host by path',
      `& 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -File grok.ps1 '--' 'say "hi"'`,
      'grok'
    ],
    ['a line PowerShell evaluates', `gemini $(Get-Date) --prompt-interactive 'say "hi"'`, 'gemini'],
    ['an agent whose prompt is typed after start', 'aider --read \'a "b"\'', 'aider'],
    ['a hand-escaped argument without a prompt', `copilot --cfg '{\\"a\\":1}'`, 'copilot'],
    ['an agent whose prompt is in the environment', `hermes --cfg '{\\"a\\":1}'`, 'hermes'],
    ['a line the user wrote', 'gemini --prompt-interactive \'say \\"hi\\"\'', undefined]
  ])('keeps %s', (_label, command, launchAgent) => {
    expect(powershellLines(command, launchAgent).map(([, line]) => line)).toEqual([
      command,
      command
    ])
  })

  it('quotes explicit .cmd overrides and runtime-guards bare agent prompts with cmd operators on both pwsh.exe and powershell.exe', () => {
    const cmdOverride = Object.fromEntries(
      powershellLines(
        `& 'C:\\a b\\agy.cmd' --prompt-interactive 'say "hi & echo X"'`,
        'antigravity'
      )
    )
    expect(cmdOverride['powershell.exe']).toBe(
      `& 'C:\\a b\\agy.cmd' --prompt-interactive '"say ""hi & echo X"""'`
    )
    expect(cmdOverride['pwsh.exe']).toContain(`'"say ""hi & echo X"""'`)
    expect(cmdOverride['pwsh.exe']).toContain('Set-StrictMode -Off')
    expect(cmdOverride['pwsh.exe']).toContain(`$PSNativeCommandArgumentPassing -eq 'Standard'`)

    const backslashNel = Object.fromEntries(
      powershellLines(`gemini --prompt-interactive '"&echo X&rem \\"\u0085'`, 'gemini')
    )
    expect(backslashNel['pwsh.exe']).toContain(`' ""&echo X&rem \\\\""\u0085 '`)

    const longOpPrompt = `fix & ${'x'.repeat(9000)}`
    const longOpCmd = `gemini --prompt-interactive '${longOpPrompt}'`
    const longOp = Object.fromEntries(powershellLines(longOpCmd, 'gemini'))
    expect(longOp['pwsh.exe']).toBe(longOpCmd)
    expect(longOp['powershell.exe']).toBe(longOpCmd)

    const bareUrl = Object.fromEntries(
      powershellLines(`openclaude --prefill 'https://example.com/?a=1&echo+X'`, 'openclaude')
    )
    for (const shell of ['pwsh.exe', 'powershell.exe'] as const) {
      expect(bareUrl[shell]).toContain(`Get-Command 'openclaude'`)
      expect(bareUrl[shell]).toContain(`'"https://example.com/?a=1&echo+X"'`)
    }

    const bareQuotedOp = Object.fromEntries(
      powershellLines(`gemini --prompt-interactive 'say "hi & echo X" now'`, 'gemini')
    )
    expect(bareQuotedOp['powershell.exe']).toContain(`'"say ""hi & echo X"" now"'`)
    expect(bareQuotedOp['powershell.exe']).toContain(`'say \\"hi & echo X\\" now'`)
    expect(bareQuotedOp['pwsh.exe']).toContain(`'"say ""hi & echo X"" now"'`)
    expect(bareQuotedOp['pwsh.exe']).toContain(`'say "hi & echo X" now'`)

    const barePercent = Object.fromEntries(
      powershellLines(`gemini --prompt-interactive '%CMDCMDLINE:~0,1%&echo X'`, 'gemini')
    )
    expect(barePercent['powershell.exe']).toContain(`'^%"CMDCMDLINE:~0,1"^%"&echo X"'`)
    expect(barePercent['pwsh.exe']).toContain(`'^%"CMDCMDLINE:~0,1"^%"&echo X"'`)

    const barePiOp = Object.fromEntries(powershellLines(`pi '"a & b"'`, 'pi'))
    expect(barePiOp['powershell.exe']).toContain(`'"""a & b"""'`)
    expect(barePiOp['powershell.exe']).toContain(`else { '"a & b"' }`)

    const joinedGeminiOp = Object.fromEntries(
      powershellLines(`gemini '--prompt-interactive=- say "hi & echo X"'`, 'gemini')
    )
    expect(joinedGeminiOp['powershell.exe']).toContain(
      `'"--prompt-interactive=- say ""hi & echo X"""'`
    )
    expect(joinedGeminiOp['powershell.exe']).toContain(
      `'--prompt-interactive=- say \\"hi & echo X\\"'`
    )
    expect(joinedGeminiOp['pwsh.exe']).toContain(`'"--prompt-interactive=- say ""hi & echo X"""'`)

    const joinedBackslashNel = Object.fromEntries(
      powershellLines(`gemini '--prompt-interactive=-"&echo X&rem \\"\u0085'`, 'gemini')
    )
    expect(joinedBackslashNel['pwsh.exe']).toContain(
      `'--prompt-interactive= -""&echo X&rem \\\\""\u0085 '`
    )

    const joinedOpenClaudeDraft = Object.fromEntries(
      powershellLines(`openclaude '--prefill=- https://example.com/?a=1&echo+X'`, 'openclaude')
    )
    for (const shell of ['pwsh.exe', 'powershell.exe'] as const) {
      expect(joinedOpenClaudeDraft[shell]).toContain(`Get-Command 'openclaude'`)
      expect(joinedOpenClaudeDraft[shell]).toContain(
        `'"--prefill=- https://example.com/?a=1&echo+X"'`
      )
    }
  })
})

describe('Windows PowerShell spawn chain startup command', () => {
  // Typing a command this long crashes PSReadLine (#31540).
  it('hands each PowerShell a prompt too long for its arguments through its own environment', () => {
    const task = '每日推进缺陷。 '.repeat(1_000)
    const attempts = buildWindowsPowerShellSpawnAttempts({
      shellPath: 'pwsh.exe',
      cwd: 'C:\\repo',
      defaultCwd: 'C:\\Users\\alice',
      startupCommand: `gemini --prompt-interactive 'say "hi" ${task}'`,
      launchAgent: 'gemini',
      resolveOptions
    })

    expect(attempts.map((attempt) => attempt.spawnEnv)).toEqual([
      { ORCA_POWERSHELL_STARTUP_COMMAND: `gemini --prompt-interactive 'say "hi" ${task}'` },
      { ORCA_POWERSHELL_STARTUP_COMMAND: `gemini --prompt-interactive 'say \\"hi\\" ${task}'` },
      undefined
    ])
    for (const attempt of attempts.slice(0, 2)) {
      expect(attempt.startupCommandDeliveredInShellArgs).toBe(true)
      expect(`"${attempt.shellPath}" ${attempt.shellArgs.join(' ')}`.length).toBeLessThan(32_767)
      const script = Buffer.from(attempt.shellArgs.at(-1)!, 'base64').toString('utf16le')
      expect(script.split('\n').at(-1)).toBe(
        'Invoke-Expression ((& { $env:ORCA_POWERSHELL_STARTUP_COMMAND; $env:ORCA_POWERSHELL_STARTUP_COMMAND = $null }) + "`n`$Global:__OrcaStartupOk = `$?"); if (-not $Global:__OrcaStartupOk) { Write-Error "failure" -ea ignore }'
      )
    }
  })

  it('re-quotes an Orca-built PowerShell launch line for the cmd.exe fallback only', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: `fix 100% of "it" & <x> | y ^ z 'q'`,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell',
      agentArgs: '--dangerously-skip-permissions'
    })
    const command = plan?.launchCommand ?? ''
    const attempts = attemptsFor(command)
    const [powershell, cmd] = attempts

    expect(powershell.startupCommand).toBeUndefined()
    expect(cmd.startupCommand).toBe(
      `claude --dangerously-skip-permissions -- "fix 100"^%" of ""it"" & <x> | y ^ z 'q'"`
    )
    // Quotes cannot survive cmd /K argv, so this line is typed into cmd.exe instead.
    expect(cmd.startupCommandDeliveredInShellArgs).toBe(false)
    // Spawners look the winner up by the shell path that actually spawned.
    expect(windowsAttemptStartupCommand(attempts, cmd.shellPath)).toBe(cmd.startupCommand)
    expect(windowsAttemptStartupCommand(attempts, powershell.shellPath)).toBeUndefined()
  })

  it('runs a double-quoted override head behind PowerShell & in the cmd.exe fallback', () => {
    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: 'fix it',
      cmdOverrides: { claude: '"C:\\Program Files\\Vendor\\claude.exe" --model "a b"' },
      platform: 'win32',
      shell: 'powershell'
    })
    const command = plan?.launchCommand ?? ''
    expect(command.startsWith('& "C:\\Program Files\\Vendor\\claude.exe"')).toBe(true)
    expect(attemptsFor(command)[1].startupCommand).toBe(
      '"C:\\Program Files\\Vendor\\claude.exe" --model "a b" -- "fix it"'
    )
  })

  it('refuses a typed & line whose single-quoted program arguments cmd.exe cannot carry', () => {
    const command = "& 'C:\\tools\\x.exe' a,b 'p & calc & q'"
    expect(convertPowerShellStartupCommandToCmd(command)).toBeNull()
    expect(attemptsFor(command)[1].startupCommand).toBeUndefined()
  })

  it('converts commas, @ and single quotes inside a double-quoted argument after PowerShell &', () => {
    expect(
      convertPowerShellStartupCommandToCmd(
        `& "C:\\Program Files\\Vendor\\claude.exe" --allowedTools "Bash(git:*),Read" "it's @home"`
      )
    ).toBe(`"C:\\Program Files\\Vendor\\claude.exe" --allowedTools "Bash(git:*),Read" "it's @home"`)
  })

  it.each([
    'claude $env:ORCA_ARGS',
    'claude "a b"',
    'gemini --prompt-interactive "multi`nline"',
    "'claude' 'x'",
    '"claude" x',
    "claude 'a'b",
    'claude --% a',
    'claude @args',
    'claude a,b',
    'Remove-Item Env:X -ErrorAction SilentlyContinue; claude',
    "if ($x) { claude 'x' }",
    "claude 'unterminated",
    // Typed line by line on main; one cmd line would run something else.
    "claude 'a'\nclaude 'b'",
    "claude 'a'\r\nclaude 'b'"
  ])('keeps %j unchanged', (command) => {
    expect(convertPowerShellStartupCommandToCmd(command)).toBeNull()
    expect(attemptsFor(command)[1].startupCommand).toBeUndefined()
  })

  it.each([
    ['is longer than cmd.exe can run', `claude '${'x'.repeat(8192)}'`],
    ['grows past that limit once quoted for cmd', `claude '${'x%'.repeat(3000)}'`]
  ])('keeps a line that %s unchanged', (_label, command) => {
    expect(convertPowerShellStartupCommandToCmd(command)).toBeNull()
    expect(attemptsFor(command)[1].startupCommand).toBeUndefined()
  })
})

it.runIf(process.platform === 'win32')(
  'preserves a script exit after an inner command fails and reports a missing program as 127',
  async ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'login-relay-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const script = join(dir, 'login.ps1')
    writeFileSync(script, 'orca-missing-inner-command\r\nexit 0')
    for (const [command, expected, relay] of [
      [join(dir, 'missing.exe'), 127, 'cli_missing'],
      [script, 0, 0]
    ] as const) {
      const login = buildWindowsHostInteractiveLoginSpawn(command, [])
      try {
        const [program, ...args] = login.args.slice(5)
        const options = { windowsHide: true, timeout: 5000 }
        // Group policy can prohibit even local scripts. Exercise the shim only where allowed.
        if (
          command === script &&
          spawnSync(program!, ['-NoProfile', '-File', script], options).status !== 0
        ) {
          continue
        }
        const result = spawnSync(program!, args, options)
        expect(result.status).toBe(expected)
        expect(await login.readExitCode()).toBe(relay)
      } finally {
        await login.cleanup()
      }
    }
  },
  // Three sequential Windows PowerShell launches on shared runners.
  20000
)
