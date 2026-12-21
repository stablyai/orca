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
    for (const env of [
      ENV,
      { SystemRoot: 'D:\\' },
      { SystemRoot: 'D:\\Custom Windows' },
      { SystemRoot: 'D:\\Fenêtres' }
    ]) {
      const spacedRootGuard = buildWindowsNativeHookGuard(exeIn('C:\\Users\\Alice'), 'claude', env)!
      expect(parseWindowsNativeHookGuard(spacedRootGuard.command, spacedRootGuard.args!)).toEqual({
        exePath: exeIn('C:\\Users\\Alice'),
        agent: 'claude'
      })
    }
    const nonSystem32 = { ...guard, command: 'X:\\Tools\\cmd.exe' }
    const nonOrcaRoot = buildWindowsNativeHookGuard(
      'C:\\User\\agent-hooks\\orca-agent-hook.exe',
      'claude',
      ENV
    )!
    const mismatchedPaths = {
      ...guard,
      args: guard.args!.map((token, idx) =>
        idx === guard.args!.indexOf(exePath)
          ? 'C:\\Users\\Jo Smith\\.orca\\agent-hooks\\other.exe'
          : token
      )
    }
    expect(parseWindowsNativeHookGuard(nonSystem32.command, nonSystem32.args!)).toBeNull()
    expect(parseWindowsNativeHookGuard(mismatchedPaths.command, mismatchedPaths.args)).toBeNull()
    const userEntry = { ...guard, args: [...guard.args!, '&', 'echo', 'user'] }
    const cleaned = removeManagedCommands(
      [
        { hooks: [guard] },
        { hooks: [legacyGuard] },
        { hooks: [userEntry] },
        { hooks: [nonSystem32] },
        { hooks: [nonOrcaRoot] },
        { hooks: [mismatchedPaths] }
      ],
      createManagedCommandMatcher('claude-hook.cmd')
    )
    expect(cleaned).toEqual([
      { hooks: [userEntry] },
      { hooks: [nonSystem32] },
      { hooks: [nonOrcaRoot] },
      { hooks: [mismatchedPaths] }
    ])
  })
})
