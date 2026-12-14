import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { buildAgentStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-startup'
import { withFreshOmpLaunch } from '../../../../shared/agent-launch/startup/omp-fresh-launch'
import { buildShellCommandFromArgv } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { withCodexStartupImageCommand } from '../../../../shared/agent-launch/startup/codex-startup-image-command'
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

  it.each([
    ['gemini -i \'say "hi" now\'', `gemini -i '"say ""hi"" now"'`],
    ["& 'C:\\a b\\codex.exe' 'in C:\\my dir\\'", `& 'C:\\a b\\codex.exe' '"in C:\\my dir\\\\"'`],
    [
      withFreshOmpLaunch('omp', 'powershell', ` -- 'say "hi"'`),
      withFreshOmpLaunch('omp', 'powershell', ` -- '"say ""hi"""'`)
    ]
  ])('escapes %j only for Windows PowerShell 5.1', (command, escaped) => {
    const lines = Object.fromEntries(powershellLines(command, 'gemini'))
    expect(lines['powershell.exe']).toBe(escaped)
    expect(lines['pwsh.exe']).toBe(command)
  })

  it.each<[string, string, TuiAgent | undefined]>([
    ['a prompt 5.1 already delivers', "gemini -i 'it''s $5 in C:\\x'", 'gemini'],
    ['an agent whose Orca wrapper escapes', 'claude \'say "hi"\'', 'claude'],
    ['a line PowerShell evaluates', 'gemini $(Get-Date) \'say "hi"\'', 'gemini'],
    ['a line the user wrote', 'gemini -i \'say \\"hi\\"\'', undefined]
  ])('keeps %s', (_label, command, launchAgent) => {
    expect(powershellLines(command, launchAgent).map(([, line]) => line)).toEqual([
      command,
      command
    ])
  })
})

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
