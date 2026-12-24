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
      expect(parseWindowsNativeHookGuard(hook!.command!, hook!.args!)).toEqual({
        exePath: exeIn(home),
        agent: 'claude'
      })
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
