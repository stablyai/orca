import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { buildAgentStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-startup'
import { recognizeAgentProcessFromCommandLine } from '../../../../shared/agent-status/process/agent-process-recognition'
import { buildShellCommandFromArgv } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { withCodexStartupImageCommand } from '../../../../shared/agent-launch/startup/codex-startup-image-command'
import {
  buildWindowsPowerShellSpawnAttempts,
  convertPowerShellStartupCommandToCmd,
  escapePowerShellAgentLaunchArgs,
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

describe('Windows PowerShell spawn chain startup command', () => {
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

  it('delivers a plain converted line in cmd.exe /K argv', () => {
    const cmd = attemptsFor("claude '--dangerously-skip-permissions'")[1]
    expect(cmd.startupCommand).toBe('claude --dangerously-skip-permissions')
    expect(cmd.shellArgs).toEqual([
      '/K',
      'chcp 65001 > nul & claude --dangerously-skip-permissions'
    ])
    expect(cmd.startupCommandDeliveredInShellArgs).toBe(true)
  })

  it.each([
    [
      buildShellCommandFromArgv(['C:\\Program Files\\x\\claude.exe', 'a b', ''], 'powershell'),
      '"C:\\Program Files\\x\\claude.exe" "a b" ""'
    ],
    ["& claude 'it''s' 'C:\\my dir\\'", `claude it's "C:\\my dir\\\\"`],
    ["codex '--yolo' '%PATH%'", 'codex --yolo ^%"PATH"^%'],
    // A quoted URL would become start's window title, so bare words cmd accepts stay bare.
    ['start https://x/?a=1', 'start https://x/?a=1'],
    ["echo 'Ready!' ~/x 'a*b' 'café'", 'echo Ready! ~/x a*b café']
  ])('converts %j', (command, expected) => {
    expect(convertPowerShellStartupCommandToCmd(command)).toBe(expected)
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

  it('keeps the Codex image wrapper rejected in the cmd.exe fallback', () => {
    const command = withCodexStartupImageCommand(
      "& 'C:\\tools\\codex.exe' 'fix a & calc & b'",
      'powershell'
    )
    expect(command.startsWith('& { ')).toBe(true)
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

describe('Windows PowerShell agent launch line escaping', () => {
  const PROMPT = 'say "hello there" now'
  const launchLine = (agent: TuiAgent, prompt = PROMPT): string =>
    buildAgentStartupPlan({
      agent,
      prompt,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell'
    })?.launchCommand ?? ''

  it('routes the args of the typed line through the escaping function and nothing else', () => {
    expect(escapePowerShellAgentLaunchArgs(launchLine('gemini'), 'gemini')).toBe(
      "if ((Get-Command 'gemini' -TotalCount 1 -ErrorAction Ignore).CommandType -eq 'Application' " +
        '-and (Test-Path Function:__OrcaEscapeNativeArgs)) { ' +
        "$OrcaAgentArgs = @('--prompt-interactive', 'say \"hello there\" now'); " +
        "$OrcaAgentArgs = @(__OrcaEscapeNativeArgs (Get-Command 'gemini' -TotalCount 1).Source $OrcaAgentArgs); " +
        "& 'gemini' @OrcaAgentArgs } " +
        'else { gemini --prompt-interactive \'say "hello there" now\' }'
    )
  })

  it.each<[TuiAgent]>([
    ['gemini'],
    ['droid'],
    ['opencode'],
    ['copilot'],
    ['cursor'],
    ['pi'],
    ['grok'],
    ['devin'],
    ['antigravity'],
    ['mimo-code'],
    ['minimax-code'],
    ['trae'],
    ['qoder']
  ])('escapes the line Orca builds for %s and leaves the requested line plain', (agent) => {
    const plain = launchLine(agent)
    const [powershell, cmd] = buildWindowsPowerShellSpawnAttempts({
      shellPath: 'powershell.exe',
      cwd: 'C:\\repo',
      defaultCwd: 'C:\\Users\\alice',
      startupCommand: plain,
      launchAgent: agent,
      resolveOptions
    })

    expect(powershell.startupCommand).toContain('__OrcaEscapeNativeArgs (Get-Command')
    expect(powershell.startupCommand).toContain('\'say "hello there" now\'')
    expect(powershell.startupCommandDeliveredInShellArgs).toBe(false)
    // cmd.exe keeps converting the plain line, not the PowerShell-only form.
    expect(cmd.startupCommand).toBe(convertPowerShellStartupCommandToCmd(plain))
    // Agent recognition and resume read the requested line, which is untouched.
    expect(recognizeAgentProcessFromCommandLine(plain)?.agent).toBe(agent)
  })

  it.each<[string, TuiAgent]>([
    ['claude has its own wrapper', 'claude'],
    ['codex has its own wrapper', 'codex'],
    ['aider sends the prompt after start', 'aider'],
    ['kimi sends the prompt after start', 'kimi'],
    ['hermes sends the prompt as a query', 'hermes']
  ])('keeps the typed line when %s', (_label, agent) => {
    expect(escapePowerShellAgentLaunchArgs(launchLine(agent), agent)).toBeNull()
  })

  it('keeps the line without a launch agent, so lines the user authored are not touched', () => {
    expect(attemptsFor(launchLine('gemini'))[0].startupCommand).toBeUndefined()
  })

  it.each([
    ['a program without arguments', 'gemini'],
    ['a variable', 'gemini --prompt-interactive "$env:PROMPT"'],
    ['a sub-expression', 'gemini --prompt-interactive $(Get-Date)'],
    ['a stop-parsing token', "gemini --% 'a'"],
    ['a quoted program without the call operator', "'gemini' 'a'"],
    ['a compound line', "gemini 'a'; gemini 'b'"],
    ['an if block', "if ($env:X) { gemini 'a' } else { Write-Error 'x' }"],
    ['two lines', "gemini 'a'\ngemini 'b'"],
    ['an unclosed quote', "gemini 'a"]
  ])('keeps the typed line for %s', (_label, command) => {
    expect(escapePowerShellAgentLaunchArgs(command, 'gemini')).toBeNull()
  })

  it('keeps Orca setup steps around the call and calls a quoted program path', () => {
    const line = "Set-Location -LiteralPath 'C:\\a b'; $env:K='v'; & 'C:\\x y\\gemini.exe' '-m' 'q'"
    const program = "'C:\\x y\\gemini.exe'"
    expect(escapePowerShellAgentLaunchArgs(line, 'gemini')).toBe(
      "Set-Location -LiteralPath 'C:\\a b'; $env:K='v'; " +
        `if ((Get-Command ${program} -TotalCount 1 -ErrorAction Ignore).CommandType -eq 'Application' ` +
        "-and (Test-Path Function:__OrcaEscapeNativeArgs)) { $OrcaAgentArgs = @('-m', 'q'); " +
        `$OrcaAgentArgs = @(__OrcaEscapeNativeArgs (Get-Command ${program} -TotalCount 1).Source $OrcaAgentArgs); ` +
        `& ${program} @OrcaAgentArgs } else { & ${program} '-m' 'q' }`
    )
  })
})
