import { describe, expect, it } from 'vitest'
import {
  buildWindowsNativeHookGuard,
  buildWindowsNativeHookGuardCommand,
  parseWindowsNativeHookGuard,
  parseWindowsNativeHookGuardCommand,
  parseWindowsNativeHookGuardPowerShellScript,
  toCmdPathArgument
} from './windows-native-hook-guard-command'
import { createManagedCommandMatcher, removeManagedCommands } from './managed-hook-command-matching'

const ENV = { SystemRoot: 'C:\\Windows' }
const exeIn = (home: string): string => `${home}\\.orca\\agent-hooks\\orca-agent-hook.exe`

function decodeGuardScript(command: string): string {
  const payload = command.match(/-EncodedCommand (\S+)/)![1]!
  const decoded = Buffer.from(payload, 'base64').toString('utf16le')
  return decoded.slice(decoded.indexOf('if (Test-Path'))
}

function replaceLauncher(command: string, launcher = 'C:/Tools/powershell.exe'): string {
  return command.replace(/^.+? -NoProfile/, `${launcher} -NoProfile`)
}

describe('Windows native hook guard', () => {
  it('spells paths for cmd and parses them back, refusing paths cmd cannot carry', () => {
    // Unspaced paths reach cmd unquoted, so its operators and %VAR% need carets.
    expect(toCmdPathArgument('C:\\Users\\a(b)&c^d,e;f=g%USERNAME%!')).toBe(
      'C:\\Users\\a^(b^)^&c^^d^,e^;f^=g%^USERNAME%^!'
    )
    // The host quotes spaced paths, and carets inside quotes would stay literal.
    expect(toCmdPathArgument('C:\\Users\\Jo (x) & ^y')).toBe('C:\\Users\\Jo (x) & ^y')
    expect(toCmdPathArgument('C:\\Users\\50% off')).toBeNull()
    expect(toCmdPathArgument('\\\\server\\share\\dev')).toBeNull()
    for (const home of [
      'C:\\Users\\dev',
      'C:\\Users\\Jo Smith',
      'D:\\Users\\a^b,c;d=e(f)&g',
      'C:\\Users\\%USERNAME%!x!',
      'C:\\Users\\Zoë 李'
    ]) {
      const hook = buildWindowsNativeHookGuard(exeIn(home), 'claude', ENV)
      expect(hook?.command).toBe('C:\\Windows\\System32\\cmd.exe')
      expect(parseWindowsNativeHookGuard(hook!.command, hook!.args!)).toEqual({
        exePath: exeIn(home),
        agent: 'claude'
      })
    }
  })

  it('builds one encoded PowerShell command string for hosts that ignore args, keeping a neutral fallback for every path', () => {
    const safe = buildWindowsNativeHookGuardCommand(exeIn('C:\\Work\\dev'), 'claude')!
    expect(safe).toContain('-EncodedCommand ')
    expect(safe).not.toContain('||')
    expect(createManagedCommandMatcher('claude-hook.cmd')(safe)).toBe(true)
    const decodedSafe = Buffer.from(safe.match(/-EncodedCommand (\S+)/)![1]!, 'base64').toString(
      'utf16le'
    )
    expect(decodedSafe).toContain('Test-Path -LiteralPath')
    expect(decodedSafe).toContain("Write-Output '{}'")
    // Bare direct guard commands installed by the previous build stay owned for cleanup.
    const legacyDirect = 'C:/Work/dev/.orca/agent-hooks/orca-agent-hook.exe claude'
    expect(parseWindowsNativeHookGuardCommand(legacyDirect)).toEqual({
      exePath: exeIn('C:\\Work\\dev'),
      agent: 'claude'
    })
    expect(createManagedCommandMatcher('claude-hook.cmd')(legacyDirect)).toBe(true)
    for (const home of [
      'C:\\Users\\Jane Doe',
      'C:\\Users\\Jane & Doe',
      "C:\\Users\\O'Neil",
      'C:\\Users\\O’Neil',
      'C:\\Users\\%USERNAME%!x!',
      'C:\\Users\\Zoë 李'
    ]) {
      const command = buildWindowsNativeHookGuardCommand(exeIn(home), 'claude')!
      expect(command, home).toContain('-EncodedCommand ')
      expect(parseWindowsNativeHookGuardPowerShellScript(decodeGuardScript(command)), home).toEqual(
        {
          exePath: exeIn(home),
          agent: 'claude'
        }
      )
      const matches = createManagedCommandMatcher('claude-hook.cmd')
      expect(matches(command), home).toBe(true)
      expect(matches(`${command} & echo user`), home).toBe(false)
      expect(matches(replaceLauncher(command)), home).toBe(false)
    }
    expect(parseWindowsNativeHookGuardCommand(`${safe} & echo user`)).toBeNull()
  })

  it('recognizes System32 PowerShell launchers whose folders contain punctuation or non-ASCII characters', () => {
    const previousRoot = process.env.SystemRoot
    process.env.SystemRoot = 'D:\\Tools (x) & Zoë'
    try {
      const command = buildWindowsNativeHookGuardCommand(exeIn('C:\\Users\\Jane Doe'), 'claude')!
      expect(command).not.toMatch(/^"/)
      expect(command).toContain('"&"')
      const matches = createManagedCommandMatcher('claude-hook.cmd')
      expect(matches(command)).toBe(true)
      expect(matches(replaceLauncher(command))).toBe(false)
    } finally {
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
  })

  it('quotes spaced SystemRoot launchers without a leading quote', () => {
    const previousRoot = process.env.SystemRoot
    process.env.SystemRoot = 'D:\\Custom Windows'
    try {
      const command = buildWindowsNativeHookGuardCommand(exeIn('C:\\Users\\Jane Doe'), 'claude')!
      expect(command).toMatch(
        /^D:\/Custom" "Windows\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe -NoProfile -EncodedCommand /
      )
      const matches = createManagedCommandMatcher('claude-hook.cmd')
      expect(matches(command)).toBe(true)
      expect(matches(replaceLauncher(command))).toBe(false)
    } finally {
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
  })

  it('handles unspaced shell metacharacters in a SystemRoot launcher', () => {
    const previousRoot = process.env.SystemRoot
    process.env.SystemRoot = 'D:\\Tools&X'
    try {
      const command = buildWindowsNativeHookGuardCommand(exeIn('C:\\Users\\Jane Doe'), 'claude')!
      expect(command).toMatch(
        /^D:\/Tools"&"X\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe -NoProfile -EncodedCommand /
      )
      const matches = createManagedCommandMatcher('claude-hook.cmd')
      expect(matches(command)).toBe(true)
      expect(matches(`${command} & echo user`)).toBe(false)
      expect(matches(replaceLauncher(command))).toBe(false)
    } finally {
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
  })

  it('uses the PATH PowerShell name when SystemRoot contains a backtick', () => {
    const previousRoot = process.env.SystemRoot
    process.env.SystemRoot = 'D:\\Tools`X'
    try {
      const command = buildWindowsNativeHookGuardCommand(exeIn('C:\\Users\\Jane Doe'), 'claude')!
      expect(command).toMatch(/^powershell\.exe -NoProfile -EncodedCommand /)
      const matches = createManagedCommandMatcher('claude-hook.cmd')
      expect(matches(command)).toBe(true)
      expect(matches(replaceLauncher(command))).toBe(false)
    } finally {
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
  })

  it('keeps a quoted literal dollar and rejects executable substitutions in launchers', () => {
    const previousRoot = process.env.SystemRoot
    process.env.SystemRoot = 'D:\\Tools$X'
    try {
      const command = buildWindowsNativeHookGuardCommand(exeIn('C:\\Users\\Jane Doe'), 'claude')!
      expect(command).toMatch(
        /^D:\/Tools"\$"X\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe -NoProfile -EncodedCommand /
      )
      const matches = createManagedCommandMatcher('claude-hook.cmd')
      expect(matches(command)).toBe(true)
      for (const launcher of [
        'C:/Windows"$(printf user >audit.txt)"/System32/WindowsPowerShell/v1.0/powershell.exe',
        'C:/Windows"$HOME"/System32/WindowsPowerShell/v1.0/powershell.exe',
        'C:/Windows"`id`"/System32/WindowsPowerShell/v1.0/powershell.exe'
      ]) {
        expect(matches(replaceLauncher(command, launcher)), launcher).toBe(false)
      }
    } finally {
      if (previousRoot === undefined) {
        delete process.env.SystemRoot
      } else {
        process.env.SystemRoot = previousRoot
      }
    }
  })

  it('owns its guard entries but never a user command that wraps the exe', () => {
    const guard = buildWindowsNativeHookGuard(exeIn('C:\\Users\\Jo Smith'), 'claude', ENV)!
    const userEntry = { ...guard, args: [...guard.args!, '&', 'echo', 'user'] }
    const cleaned = removeManagedCommands(
      [{ hooks: [guard] }, { hooks: [userEntry] }],
      createManagedCommandMatcher('claude-hook.cmd')
    )
    expect(cleaned).toEqual([{ hooks: [userEntry] }])
  })
})
