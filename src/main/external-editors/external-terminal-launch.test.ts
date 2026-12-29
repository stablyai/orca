import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { describe, expect, it } from 'vitest'
import {
  launchExternalTerminal,
  resolveExternalTerminalLaunchSpec
} from './external-terminal-launch'

describe('resolveExternalTerminalLaunchSpec', () => {
  it('returns null when command is blank', async () => {
    expect(await resolveExternalTerminalLaunchSpec('   ', '/tmp/work')).toBeNull()
  })

  it('passes metacharacters as a separate POSIX argument, including after quoted parameter expansion', async () => {
    const spec = await resolveExternalTerminalLaunchSpec(
      '"${HOME}/bin/alacritty" --working-directory={cwd}',
      "/Users/alice/my 'work' $(printf foo)",
      { platform: 'darwin' }
    )
    expect(spec).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: [
        '-c',
        '"${HOME}/bin/alacritty" --working-directory="$1"',
        'orca-external-terminal',
        "/Users/alice/my 'work' $(printf foo)"
      ]
    })
  })

  it('avoids double-quoting standalone quoted placeholders', async () => {
    for (const template of [
      'alacritty --working-directory "{cwd}"',
      "alacritty --working-directory '{cwd}'"
    ]) {
      expect(
        await resolveExternalTerminalLaunchSpec(template, '/Users/alice/My Project', {
          platform: 'linux'
        })
      ).toMatchObject({
        spawnArgs: [
          '-c',
          'alacritty --working-directory "$1"',
          'orca-external-terminal',
          '/Users/alice/My Project'
        ]
      })
    }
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
      'echo "$(echo "foo{cwd}")"',
      'echo "${HOME:-"foo{cwd}"}"',
      'cat <<EOF\n{cwd}\nEOF',
      'cat <<EOF\r\n{cwd}\r\nEOF',
      'sh -c {cwd}',
      'sh -c -- {cwd}',
      'sh -e -c {cwd}',
      '"${SHELL}" -lc -- {cwd}',
      'env /bin/sh "-c" -- "{cwd}"',
      'alacritty -e /bin/bash --noprofile -ec --',
      'kitty fish --command {cwd}',
      'bash -lc'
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
      spawnArgs: ['-c', 'echo \\\\"$1"', 'orca-external-terminal', '/tmp/My Project']
    })
    expect(
      await resolveExternalTerminalLaunchSpec("echo 'a`b' {cwd}", '/tmp/My Project', {
        platform: 'linux'
      })
    ).toMatchObject({
      spawnArgs: ['-c', 'echo \'a`b\' "$1"', 'orca-external-terminal', '/tmp/My Project']
    })
  })

  it('rejects env split strings before a workspace argument, including nested and appended paths', async () => {
    for (const command of [
      "env -S 'bash -c' {cwd}",
      '/usr/bin/env --split-string="sh -c"',
      "env $OPTIONS -S 'sh -c' {cwd}",
      "kitty --title env -e env -iS'bash -c' {cwd}",
      "alacritty --command=/usr/bin/env --split-string 'sh -c' {cwd}",
      'env -S {cwd}'
    ]) {
      expect(
        await resolveExternalTerminalLaunchSpec(command, '/work/project; $name', {
          platform: 'linux'
        }),
        command
      ).toBeNull()
    }
    const spec = await resolveExternalTerminalLaunchSpec(
      'env TERM=xterm kitty --title env --directory {cwd}',
      '/work/project; $name',
      { platform: 'linux' }
    )
    expect(spec?.spawnArgs).toEqual([
      '-c',
      'env TERM=xterm kitty --title env --directory "$1"',
      'orca-external-terminal',
      '/work/project; $name'
    ])
  })

  it('distinguishes a terminal title from a nested PowerShell command', async () => {
    const template = 'alacritty --title PowerShell --working-directory {cwd}'
    const spec = await resolveExternalTerminalLaunchSpec(template, '/tmp/my work', {
      platform: 'linux'
    })
    expect(spec?.spawnArgs).toEqual([
      '-c',
      'alacritty --title PowerShell --working-directory "$1"',
      'orca-external-terminal',
      '/tmp/my work'
    ])
    for (const command of [
      'alacritty --title "PowerShell" -e pwsh -c {cwd}',
      'alacritty --title "" powershell -Command {cwd}',
      'alacritty -e pwsh -Command Set-Location {cwd}'
    ]) {
      expect(
        await resolveExternalTerminalLaunchSpec(command, '/tmp/work', { platform: 'linux' }),
        command
      ).toBeNull()
    }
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

  it('keeps a Windows directory literal through cmd and PowerShell -Command parsing', async () => {
    for (const command of [
      'pwsh -NoExit -Command Set-Location {cwd}',
      'pwsh -NoExit -Command Set-Location'
    ]) {
      const spec = await resolveExternalTerminalLaunchSpec(
        command,
        "C:\\work\\O'Brien $(Write-Host test) & [x]",
        { platform: 'win32' }
      )
      expect(spec?.spawnArgs.at(-1)).toBe(
        '"pwsh -NoExit -Command Set-Location -LiteralPath "\'C:\\work\\O\'\'Brien $(Write-Host test) & [x]\'""'
      )
    }
  })

  it('leaves ordinary PowerShell arguments literal and refuses unsupported code positions', async () => {
    const path = 'C:\\work\\$(Write-Host test)'
    const spec = await resolveExternalTerminalLaunchSpec(
      'pwsh -NoExit -WorkingDirectory "{cwd}"',
      path,
      { platform: 'win32' }
    )
    expect(spec?.spawnArgs.at(-1)).toBe(
      '"pwsh -NoExit -WorkingDirectory "C:\\work\\$(Write-Host test)""'
    )
    const profile = await resolveExternalTerminalLaunchSpec('wt -p "PowerShell" -d {cwd}', path, {
      platform: 'win32'
    })
    expect(profile?.spawnArgs.at(-1)).toBe('"wt -p "PowerShell" -d "C:\\work\\$(Write-Host test)""')
    expect(
      await resolveExternalTerminalLaunchSpec('env wt -d {cwd}', 'C:\\work\\a;b', {
        platform: 'win32'
      })
    ).toBeNull()
    for (const command of [
      'powershell -Command Write-Host {cwd}',
      'pwsh -c',
      'wt pwsh -Command Set-Location {cwd}',
      'wt -d {cwd} pwsh -Command Set-Location {cwd}',
      'wt -d ^"{cwd}"',
      'cmd.exe /d /s /c {cwd}',
      'cmd.exe /k{cwd}',
      'wt --title "PowerShell" pwsh -Command {cwd}',
      'pwsh -wd . -c Write-Host {cwd}'
    ]) {
      expect(
        await resolveExternalTerminalLaunchSpec(command, path, { platform: 'win32' }),
        command
      ).toBeNull()
    }
  })

  it.runIf(process.platform === 'win32')(
    'changes to the literal directory in Windows PowerShell',
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "O'Brien $(Write-Host test) & [x]-"))
      try {
        const spec = await resolveExternalTerminalLaunchSpec(
          'powershell.exe -NoProfile -Command Set-Location "{cwd}"',
          directory
        )
        if (spec?.kind !== 'shell') {
          throw new Error('Expected a PowerShell launch through cmd.exe')
        }
        const result = await runProcess({
          program: spec.spawnCmd,
          args: spec.spawnArgs,
          windowsVerbatimArguments: spec.windowsVerbatimArguments
        })
        expect(result.code, result.stderr).toBe(0)
        expect(result.stdout).toBe('')
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )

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
      spawnArgs: ['-c', 'open -a Ghostty "$1"', 'orca-external-terminal', '/Users/alice/repo']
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
      spawnArgs: [
        '-c',
        '\'/Applications/My Term/bin/term\' "$1"',
        'orca-external-terminal',
        '/Users/alice/My Project'
      ]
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
      spawnArgs: [
        '-c',
        '"/Applications/My Term/bin/term" "$1"',
        'orca-external-terminal',
        '/Users/alice/repo'
      ]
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

  it('launches an unquoted POSIX executable path containing spaces without {cwd}', async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-ext-term-alice's-"))
    try {
      const binPath = join(dir, 'Terminal App')
      const outPath = `${binPath}.arg`
      writeFileSync(binPath, `#!/bin/sh\nprintf '%s' "$1" > "$0.arg"\n`)
      chmodSync(binPath, 0o755)

      const spec = await resolveExternalTerminalLaunchSpec(
        binPath,
        "/tmp/My 'Workspace' $(printf foo)\nnext"
      )
      expect(spec).not.toBeNull()
      await expect(launchExternalTerminal(spec!)).resolves.toBe('accepted')
      expect(readFileSync(outPath, 'utf8')).toBe("/tmp/My 'Workspace' $(printf foo)\nnext")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
