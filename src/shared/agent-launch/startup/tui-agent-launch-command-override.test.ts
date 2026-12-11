import { describe, expect, it } from 'vitest'
import { structuredAgentCommandPlan } from './tui-agent-launch-command-override'

describe('structuredAgentCommandPlan', () => {
  it('reads quoted program text as a literal path but refuses wildcards and shell syntax', () => {
    expect(
      structuredAgentCommandPlan('"C:\\Program Files (x86)\\R&D\\claude.exe" --verbose', 'win32')
    ).toEqual({ program: 'C:\\Program Files (x86)\\R&D\\claude.exe', prefixArgs: ['--verbose'] })
    expect(structuredAgentCommandPlan("'/opt/a (b)/claude'", 'linux')).toEqual({
      program: '/opt/a (b)/claude',
      prefixArgs: []
    })
    expect(structuredAgentCommandPlan('/opt/a\\ \\(b\\)/claude', 'linux')).toEqual({
      program: '/opt/a (b)/claude',
      prefixArgs: []
    })
    for (const [command, platform] of [
      ['C:\\R&D\\claude.exe', 'win32'],
      ['"C:\\Tools\\claude.exe" a && calc', 'win32'],
      ['"C:\\Tools\\claude.exe" "a&b"', 'win32'],
      ['/opt/a(b)/claude', 'linux'],
      ['claude|calc', 'linux'],
      ['"C:\\Tools [x]\\claude.exe"', 'win32'],
      ["'/opt/a*b/claude'", 'linux'],
      ['"clau?e"', 'linux']
    ] as const) {
      expect(structuredAgentCommandPlan(command, platform)).toBeNull()
    }
  })
})
