import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-startup'
import { buildShellCommandFromArgv } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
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

    expect(powershell.shellPath).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    )
    expect(powershell.startupCommand).toBeUndefined()
    expect(cmd.shellPath).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(cmd.startupCommand).toBe(
      `claude --dangerously-skip-permissions -- "fix 100"^%" of ""it"" & <x> | y ^ z 'q'"`
    )
    // Quotes cannot survive cmd /K argv, so this line is typed into cmd.exe instead.
    expect(cmd.startupCommandDeliveredInShellArgs).toBe(false)
    // Spawners look the winner up by the shell path that actually spawned.
    expect(windowsAttemptStartupCommand(attempts, cmd.shellPath)).toBe(cmd.startupCommand)
    expect(windowsAttemptStartupCommand(attempts, powershell.shellPath)).toBeUndefined()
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

  it('keeps a line longer than cmd.exe can run unchanged', () => {
    const command = `claude '${'x'.repeat(8192)}'`
    expect(convertPowerShellStartupCommandToCmd(command)).toBeNull()
    expect(attemptsFor(command)[1].startupCommand).toBeUndefined()
  })
})
