import { describe, expect, it } from 'vitest'
import {
  buildWindowsNativeHookGuard,
  parseWindowsNativeHookGuard,
  toCmdPathArgument
} from './windows-native-hook-guard-command'
import { createManagedCommandMatcher, removeManagedCommands } from './managed-hook-command-matching'

const ENV = { SystemRoot: 'C:\\Windows' }
const exeIn = (home: string): string => `${home}\\.orca\\agent-hooks\\orca-agent-hook.exe`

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

  it('owns current and legacy guard entries but never a user command that wraps the exe', () => {
    const exePath = exeIn('C:\\Users\\Jo Smith')
    const guard = buildWindowsNativeHookGuard(exePath, 'claude', ENV)!
    expect(guard.args).toContain('ORCA_PANE_KEY')
    expect(guard.args).toContain('ORCA_AGENT_PANE')
    expect(guard.args).toContain('exist')
    const legacyGuard = {
      type: 'command' as const,
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/v:off', '/c', '2>nul', exePath, 'claude', '||', '(echo', '{}&', 'exit', '0)'],
      timeout: 10
    }
    expect(parseWindowsNativeHookGuard(legacyGuard.command, legacyGuard.args)).toEqual({
      exePath,
      agent: 'claude'
    })
    for (const sr of ['C:\\Windows', 'D:\\', 'D:\\Custom Windows', 'D:\\Fenêtres']) {
      const h = buildWindowsNativeHookGuard(exeIn('C:\\Users\\Alice'), 'claude', {
        SystemRoot: sr
      })!
      expect(parseWindowsNativeHookGuard(h.command, h.args!)).toEqual({
        exePath: exeIn('C:\\Users\\Alice'),
        agent: 'claude'
      })
    }
    const nonSystem32 = { ...guard, command: 'X:\\Tools\\cmd.exe' }
    const nonOrca = buildWindowsNativeHookGuard(
      'C:\\User\\agent-hooks\\orca-agent-hook.exe',
      'claude',
      ENV
    )!
    const idx = guard.args!.indexOf(exePath)
    const mismatched = {
      ...guard,
      args: guard.args!.map((t, i) =>
        i === idx ? 'C:\\Users\\Jo Smith\\.orca\\agent-hooks\\other.exe' : t
      )
    }
    expect(parseWindowsNativeHookGuard(nonSystem32.command, nonSystem32.args!)).toBeNull()
    expect(parseWindowsNativeHookGuard(mismatched.command, mismatched.args)).toBeNull()
    const userEntry = { ...guard, args: [...guard.args!, '&', 'echo', 'user'] }
    const keep = [userEntry, nonSystem32, nonOrca, mismatched].map((h) => ({ hooks: [h] }))
    expect(
      removeManagedCommands(
        [{ hooks: [guard] }, { hooks: [legacyGuard] }, ...keep],
        createManagedCommandMatcher('claude-hook.cmd')
      )
    ).toEqual(keep)
  })
})
