import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  launchExternalTerminal,
  resolveExternalTerminalLaunchSpec
} from './external-terminal-launch'

describe('resolveExternalTerminalLaunchSpec', () => {
  it('returns null when command is blank', async () => {
    expect(await resolveExternalTerminalLaunchSpec('   ', '/tmp/work')).toBeNull()
  })

  it('quotes spaced and shell-metacharacter paths safely on POSIX', async () => {
    const spec = await resolveExternalTerminalLaunchSpec(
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

  it('avoids double-quoting when the template wraps {cwd} in double or single quotes', async () => {
    const doubleQuoted = await resolveExternalTerminalLaunchSpec(
      'alacritty --working-directory "{cwd}"',
      '/Users/alice/My Project',
      { platform: 'linux' }
    )
    expect(doubleQuoted).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', "alacritty --working-directory '/Users/alice/My Project'"]
    })

    const singleQuoted = await resolveExternalTerminalLaunchSpec(
      "alacritty --working-directory '{cwd}'",
      '/Users/alice/My Project',
      { platform: 'linux' }
    )
    expect(singleQuoted).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', "alacritty --working-directory '/Users/alice/My Project'"]
    })
  })

  it('rejects {cwd} embedded inside surrounding quotes to prevent shell command substitution', async () => {
    expect(
      await resolveExternalTerminalLaunchSpec(
        'alacritty "--working-directory={cwd}"',
        '/tmp/$(printf injected)',
        { platform: 'darwin' }
      )
    ).toBeNull()
    expect(
      await resolveExternalTerminalLaunchSpec("sh -c 'cd {cwd}'", '/tmp/work', {
        platform: 'linux'
      })
    ).toBeNull()
  })

  it('rejects unsafe POSIX backtick, backslash-escape, and expansion contexts for {cwd}', async () => {
    for (const template of [
      'echo `{cwd}`',
      'echo "`{cwd}`"',
      'echo "prefix `date`" {cwd}',
      'echo \\{cwd}',
      'echo \\"{cwd}"',
      'echo \\"{cwd}\\"',
      "echo \\'{cwd}'",
      'echo \\\\\\{cwd}',
      "echo $'{cwd}'",
      'echo ${cwd}',
      'echo $(( {cwd} ))',
      'echo "$(echo "foo{cwd}")"'
    ]) {
      expect(
        await resolveExternalTerminalLaunchSpec(template, "/tmp/a$(touch PWNED)'b", {
          platform: 'darwin'
        }),
        template
      ).toBeNull()
    }

    // Even backslash counts and literal backticks inside single quotes remain valid on POSIX.
    expect(
      await resolveExternalTerminalLaunchSpec('echo \\\\{cwd}', '/tmp/My Project', {
        platform: 'linux'
      })
    ).toMatchObject({
      spawnArgs: ['-c', "echo \\\\'/tmp/My Project'"]
    })
    expect(
      await resolveExternalTerminalLaunchSpec("echo 'a`b' {cwd}", '/tmp/My Project', {
        platform: 'linux'
      })
    ).toMatchObject({
      spawnArgs: ['-c', "echo 'a`b' '/tmp/My Project'"]
    })
  })

  it('allows unquoted apostrophes on Windows while rejecting unbalanced single quotes on POSIX', async () => {
    const winSpec = await resolveExternalTerminalLaunchSpec(
      "wt --title it's -d {cwd}",
      'C:\\Users\\John Smith\\repo',
      { platform: 'win32' }
    )
    expect(winSpec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: expect.stringMatching(/cmd\.exe$/i),
      spawnArgs: [
        '/d',
        '/v:off',
        '/s',
        '/c',
        '"wt --title it\'s -d "C:\\Users\\John Smith\\repo""'
      ],
      windowsVerbatimArguments: true
    })

    expect(
      await resolveExternalTerminalLaunchSpec("wt --title it's -d {cwd}", '/tmp/work', {
        platform: 'linux'
      })
    ).toBeNull()
  })

  it('quotes spaced Windows paths for cmd.exe with /v:off and sets console visibility per launcher', async () => {
    const guiSpec = await resolveExternalTerminalLaunchSpec(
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

    const consoleSpec = await resolveExternalTerminalLaunchSpec(
      'cmd.exe /K cd /d {cwd}',
      'C:\\Users\\John Smith\\repo',
      { platform: 'win32' }
    )
    expect(consoleSpec).toMatchObject({
      kind: 'shell',
      hideWindowsConsole: false
    })
  })

  it('falls back to appending path when {cwd} is omitted and quotes direct spaced executables', async () => {
    const spec = await resolveExternalTerminalLaunchSpec('open -a Ghostty', '/Users/alice/repo', {
      platform: 'darwin'
    })
    expect(spec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', 'open -a Ghostty /Users/alice/repo']
    })

    const posixDirect = await resolveExternalTerminalLaunchSpec(
      '/Applications/My Term/bin/term',
      '/Users/alice/My Project',
      {
        platform: 'darwin',
        fileExists: (filePath) => filePath === '/Applications/My Term/bin/term'
      }
    )
    expect(posixDirect).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', "'/Applications/My Term/bin/term' '/Users/alice/My Project'"]
    })

    const alreadyQuotedPosix = await resolveExternalTerminalLaunchSpec(
      '"/Applications/My Term/bin/term"',
      '/Users/alice/repo',
      {
        platform: 'darwin',
        fileExists: () => true
      }
    )
    expect(alreadyQuotedPosix).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', '"/Applications/My Term/bin/term" /Users/alice/repo']
    })

    const winDirect = await resolveExternalTerminalLaunchSpec(
      'C:\\Program Files\\Terminal\\term.exe',
      'C:\\Users\\John Smith\\repo',
      { platform: 'win32' }
    )
    expect(winDirect).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: expect.stringMatching(/cmd\.exe$/i),
      spawnArgs: [
        '/d',
        '/v:off',
        '/s',
        '/c',
        '""C:\\Program Files\\Terminal\\term.exe" "C:\\Users\\John Smith\\repo""'
      ],
      windowsVerbatimArguments: true
    })

    const winConsoleDirect = await resolveExternalTerminalLaunchSpec(
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      'C:\\Users\\John Smith\\repo',
      { platform: 'win32' }
    )
    expect(winConsoleDirect).toMatchObject({
      kind: 'shell',
      hideWindowsConsole: false
    })
  })
})

describe.skipIf(process.platform === 'win32')('launchExternalTerminal startup detection', () => {
  it('rejects when a shell-launched command exits immediately with a non-zero status', async () => {
    const spec = await resolveExternalTerminalLaunchSpec('false {cwd}', '/tmp', {
      platform: 'darwin'
    })
    expect(spec).not.toBeNull()
    await expect(launchExternalTerminal(spec!)).rejects.toThrow(/exited with code 1/)
  })

  it('resolves when a shell-launched command exits immediately with status 0', async () => {
    const spec = await resolveExternalTerminalLaunchSpec('true {cwd}', '/tmp', {
      platform: 'darwin'
    })
    expect(spec).not.toBeNull()
    await expect(launchExternalTerminal(spec!)).resolves.toBeUndefined()
  })

  it('launches an unquoted POSIX executable path containing spaces without {cwd}', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-ext-term-'))
    try {
      const binPath = join(dir, 'Terminal App')
      const outPath = join(dir, 'arg.txt')
      writeFileSync(binPath, `#!/bin/sh\nprintf '%s' "$1" > '${outPath}'\n`)
      chmodSync(binPath, 0o755)

      const spec = await resolveExternalTerminalLaunchSpec(binPath, '/tmp/My Workspace')
      expect(spec).not.toBeNull()
      await expect(launchExternalTerminal(spec!)).resolves.toBeUndefined()
      expect(readFileSync(outPath, 'utf8')).toBe('/tmp/My Workspace')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
