import { describe, expect, it } from 'vitest'
import { resolveExternalTerminalLaunchSpec } from './external-terminal-launch'

describe('resolveExternalTerminalLaunchSpec', () => {
  it('returns null when command is blank', () => {
    expect(resolveExternalTerminalLaunchSpec('   ', '/tmp/work')).toBeNull()
  })

  it('quotes spaced and shell-metacharacter paths safely on POSIX', () => {
    const spec = resolveExternalTerminalLaunchSpec(
      'open -a Ghostty {cwd}',
      "/Users/alice/my 'work' $(touch /tmp/pwn)",
      { platform: 'darwin' }
    )
    expect(spec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', "open -a Ghostty '/Users/alice/my '\\''work'\\'' $(touch /tmp/pwn)'"]
    })
  })

  it('avoids double-quoting when the template wraps {cwd} in quotes', () => {
    const spec = resolveExternalTerminalLaunchSpec(
      'alacritty --working-directory "{cwd}"',
      '/Users/alice/My Project',
      { platform: 'linux' }
    )
    expect(spec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', "alacritty --working-directory '/Users/alice/My Project'"]
    })
  })

  it('quotes spaced Windows paths for cmd.exe with /v:off', () => {
    const spec = resolveExternalTerminalLaunchSpec('wt -d {cwd}', 'C:\\Users\\John Smith\\repo', {
      platform: 'win32'
    })
    expect(spec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: expect.stringMatching(/cmd\.exe$/i),
      spawnArgs: ['/d', '/v:off', '/s', '/c', '"wt -d "C:\\Users\\John Smith\\repo""'],
      windowsVerbatimArguments: true
    })
  })

  it('falls back to appending path when {cwd} is omitted', () => {
    const spec = resolveExternalTerminalLaunchSpec('open -a Ghostty', '/Users/alice/repo', {
      platform: 'darwin'
    })
    expect(spec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', 'open -a Ghostty /Users/alice/repo']
    })
  })
})
