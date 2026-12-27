import { describe, expect, it } from 'vitest'
import {
  launchExternalTerminal,
  resolveExternalTerminalLaunchSpec
} from './external-terminal-launch'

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

  it('rejects {cwd} embedded inside surrounding quotes to prevent shell command substitution', () => {
    expect(
      resolveExternalTerminalLaunchSpec(
        'alacritty "--working-directory={cwd}"',
        '/tmp/$(printf injected)',
        { platform: 'darwin' }
      )
    ).toBeNull()
    expect(
      resolveExternalTerminalLaunchSpec("sh -c 'cd {cwd}'", '/tmp/work', { platform: 'linux' })
    ).toBeNull()
  })

  it('quotes spaced Windows paths for cmd.exe with /v:off and sets console visibility per launcher', () => {
    const guiSpec = resolveExternalTerminalLaunchSpec(
      'wt -d {cwd}',
      'C:\\Users\\John Smith\\repo',
      { platform: 'win32' }
    )
    expect(guiSpec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: expect.stringMatching(/cmd\.exe$/i),
      spawnArgs: ['/d', '/v:off', '/s', '/c', '"wt -d "C:\\Users\\John Smith\\repo""'],
      windowsVerbatimArguments: true
    })

    const consoleSpec = resolveExternalTerminalLaunchSpec(
      'cmd.exe /K cd /d {cwd}',
      'C:\\Users\\John Smith\\repo',
      { platform: 'win32' }
    )
    expect(consoleSpec).toMatchObject({
      kind: 'shell',
      hideWindowsConsole: false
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

describe.skipIf(process.platform === 'win32')('launchExternalTerminal startup detection', () => {
  it('rejects when a shell-launched command exits immediately with a non-zero status', async () => {
    const spec = resolveExternalTerminalLaunchSpec('false {cwd}', '/tmp', { platform: 'darwin' })
    expect(spec).not.toBeNull()
    await expect(launchExternalTerminal(spec!)).rejects.toThrow(/exited with code 1/)
  })

  it('resolves when a shell-launched command exits immediately with status 0', async () => {
    const spec = resolveExternalTerminalLaunchSpec('true {cwd}', '/tmp', { platform: 'darwin' })
    expect(spec).not.toBeNull()
    await expect(launchExternalTerminal(spec!)).resolves.toBeUndefined()
  })
})
