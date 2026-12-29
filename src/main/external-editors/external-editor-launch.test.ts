import { afterEach, describe, expect, it, vi } from 'vitest'
import { isRemoteSshEditorCommand } from '#shared/editor/launch/remote-ssh-editor-launcher'
import {
  resolveExternalEditorExecutable,
  resolveExternalEditorLaunchSpec
} from './external-editor-launch'

const POSIX_HOME = '/Users/dev'
const SPACED_POSIX_HOME = '/Users/John Smith'
const WINDOWS_HOME = 'C:\\Users\\dev'

describe('Windows custom editor targets', () => {
  it.each([
    ['code --new-window', '"code --new-window --remote "wsl+Ubuntu" "/mnt/c/my repo""'],
    ['code -n', '"code -n --remote "wsl+Ubuntu" "/mnt/c/my repo""'],
    ['code --profile "R&D"', '"code --profile "R&D" --remote "wsl+Ubuntu" "/mnt/c/my repo""'],
    ['cursor --wait', '"cursor --wait --remote "wsl+Ubuntu" "/mnt/c/my repo""'],
    ['code --remote ssh-remote+dev', '"code --remote ssh-remote+dev "C:\\my repo""'],
    ['code "--remote" ssh-remote+dev', '"code "--remote" ssh-remote+dev "C:\\my repo""'],
    ['code "--remote=ssh-remote+dev"', '"code "--remote=ssh-remote+dev" "C:\\my repo""'],
    ['code -n --', '"code -n -- "C:\\my repo""'],
    ['code --goto', '"code --goto "C:\\my repo""'],
    ['code -g -n', '"code -g -n "C:\\my repo""'],
    ['code --transient', '"code --transient "C:\\my repo""'],
    ['code --transient -n', '"code --transient -n "C:\\my repo""'],
    ['code -n --transient', '"code -n --transient "C:\\my repo""'],
    ['code --add', '"code --add "C:\\my repo""'],
    ['code --diff', '"code --diff "C:\\my repo""'],
    ['code -n --folder-uri', '"code -n --folder-uri "C:\\my repo""'],
    ['code --file-uri', '"code --file-uri "C:\\my repo""'],
    ['code --disable-extension', '"code --disable-extension "C:\\my repo""'],
    ['code C:\\notes.txt', '"code C:\\notes.txt "C:\\my repo""'],
    ['my-editor --wait', '"my-editor --wait "C:\\my repo""'],
    ['code --version; my-editor', '"code --version; my-editor "C:\\my repo""'],
    ['code --version && my-editor', '"code --version && my-editor "C:\\my repo""']
  ])('selects the WSL target only for an editor that supports it: %s', (command, expected) => {
    const spec = resolveExternalEditorLaunchSpec(command, 'C:\\my repo', {
      platform: 'win32',
      wslSharePath: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\my repo'
    })
    expect(spec.spawnArgs.at(-1)).toBe(expected)
  })

  it.each([
    ['my.app', true, '/mnt/c/my.app/'],
    ['a.md', false, '/mnt/c/a.md'],
    ['Makefile', false, '--goto /mnt/c/Makefile'],
    ['repo', true, '/mnt/c/repo']
  ])(
    'tells the editor whether the WSL target %s is a folder',
    (name, targetIsDirectory, target) => {
      const spec = resolveExternalEditorLaunchSpec('code -n', `C:\\${name}`, {
        platform: 'win32',
        wslSharePath: `\\\\wsl.localhost\\Ubuntu\\mnt\\c\\${name}`,
        targetIsDirectory
      })
      expect(spec.spawnArgs.at(-1)).toBe(`"code -n --remote "wsl+Ubuntu" ${target}"`)
    }
  )

  it('opens a dotted WSL folder as a folder with plain code', () => {
    const spec = resolveExternalEditorLaunchSpec(
      'code',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\my.app',
      { platform: 'win32', fileExists: () => false, targetIsDirectory: true }
    )
    expect(spec.spawnArgs).toEqual(['--remote', 'wsl+Ubuntu', '/home/me/my.app/'])
  })

  it('keeps the Windows path for a local VS Code workspace', () => {
    const spec = resolveExternalEditorLaunchSpec('code -n', 'C:\\my repo', { platform: 'win32' })
    expect(spec.spawnArgs.at(-1)).toBe('"code -n "C:\\my repo""')
  })

  it('rejects a line break in the injected WSL remote argument', () => {
    expect(() =>
      resolveExternalEditorLaunchSpec('code -n', 'C:\\repo', {
        platform: 'win32',
        wslSharePath: '\\\\wsl.localhost\\Ubuntu\nDev\\mnt\\c\\repo'
      })
    ).toThrow('cmd.exe cannot receive an argument containing a line break')
  })
})

describe('external editor tilde launcher paths', () => {
  it('expands quoted and spaced ~/ paths directly instead of sending them through a shell', () => {
    const vscodeCli = `${POSIX_HOME}/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`
    const cursorCli = `${POSIX_HOME}/bin/cursor`

    expect(
      resolveExternalEditorLaunchSpec(
        '"~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"',
        '/tmp/repo',
        { platform: 'darwin', homePath: POSIX_HOME, fileExists: () => false }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: vscodeCli,
      spawnArgs: ['/tmp/repo']
    })

    expect(
      resolveExternalEditorExecutable(
        '"~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"',
        { platform: 'darwin', homePath: POSIX_HOME, fileExists: () => false }
      )
    ).toBe(vscodeCli)

    expect(
      resolveExternalEditorLaunchSpec(
        '~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
        '/tmp/repo',
        {
          platform: 'darwin',
          homePath: POSIX_HOME,
          fileExists: (candidate) => candidate === vscodeCli
        }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: vscodeCli,
      spawnArgs: ['/tmp/repo']
    })

    expect(
      resolveExternalEditorLaunchSpec('"~/bin/cursor"', '/tmp/repo', {
        platform: 'darwin',
        homePath: POSIX_HOME,
        fileExists: () => false
      })
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: cursorCli,
      spawnArgs: ['--new-window', '/tmp/repo']
    })

    expect(
      resolveExternalEditorExecutable('"~/bin/cursor"', {
        platform: 'darwin',
        homePath: POSIX_HOME,
        fileExists: () => false
      })
    ).toBe(cursorCli)

    expect(
      resolveExternalEditorExecutable('~/bin/cursor', {
        platform: 'darwin',
        homePath: SPACED_POSIX_HOME,
        fileExists: () => false
      })
    ).toBe(`${SPACED_POSIX_HOME}/bin/cursor`)
  })

  it('expands quoted ~/ launcher paths on Windows and keeps ~/ commands with arguments on the shell path', () => {
    const winCode = `${WINDOWS_HOME}\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd`

    expect(
      resolveExternalEditorLaunchSpec(
        '"~/AppData/Local/Programs/Microsoft VS Code/bin/code.cmd"',
        'C:\\repo',
        { platform: 'win32', homePath: WINDOWS_HOME, fileExists: () => false }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: winCode,
      spawnArgs: ['C:\\repo']
    })

    expect(
      resolveExternalEditorLaunchSpec(
        '~/AppData/Local/Programs/Microsoft VS Code/bin/code.cmd',
        'C:\\repo',
        {
          platform: 'win32',
          homePath: WINDOWS_HOME,
          fileExists: (candidate) => candidate === winCode
        }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: winCode,
      spawnArgs: ['C:\\repo']
    })

    expect(
      resolveExternalEditorLaunchSpec('~/bin/code.cmd --wait C:\\tmp\\test.exe', 'C:\\repo', {
        platform: 'win32',
        homePath: WINDOWS_HOME,
        fileExists: () => false
      })
    ).toEqual(
      expect.objectContaining({
        kind: 'shell',
        spawnArgs: [
          '/d',
          '/v:off',
          '/s',
          '/c',
          '""%USERPROFILE%/bin/code.cmd" --wait C:\\tmp\\test.exe C:\\repo"'
        ]
      })
    )

    expect(
      resolveExternalEditorLaunchSpec('~/bin/my-editor --wait', '/tmp/repo', {
        platform: 'darwin',
        homePath: POSIX_HOME,
        fileExists: () => false
      })
    ).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', '~/bin/my-editor --wait /tmp/repo']
    })
  })

  it.each([
    ['darwin', '"~/My App/code" --wait', '~/"My App/code" --wait /repo'],
    ['darwin', "'~/My App/code' --wait", "~/'My App/code' --wait /repo"],
    ['win32', '"~\\My App\\code.cmd" --wait', '""%USERPROFILE%\\My App\\code.cmd" --wait /repo"']
  ] as const)('lets the %s shell expand ~ in %s', (platform, command, shellCommand) => {
    const { spawnArgs } = resolveExternalEditorLaunchSpec(command, '/repo', {
      platform,
      fileExists: () => false
    })
    expect(spawnArgs.at(-1)).toBe(shellCommand)
  })

  it('recognizes quoted and spaced ~/ paths in the Remote SSH capability check', () => {
    expect(
      isRemoteSshEditorCommand(
        '"~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"'
      )
    ).toBe(true)
    expect(
      isRemoteSshEditorCommand(
        '~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
      )
    ).toBe(true)
    expect(
      isRemoteSshEditorCommand('"~/AppData/Local/Programs/Microsoft VS Code/bin/code.cmd"')
    ).toBe(true)
    expect(isRemoteSshEditorCommand('"~/Applications/Zed Preview.app/Contents/MacOS/cli"')).toBe(
      true
    )
    expect(isRemoteSshEditorCommand('~/bin/code --wait')).toBe(false)
    expect(
      isRemoteSshEditorCommand('"~/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl"')
    ).toBe(false)
  })
})

describe('Windows bundled Cursor and Grok Build CLI fallback', () => {
  const LOCAL_APP_DATA = 'C:\\Users\\dev\\AppData\\Local'
  const PROGRAM_FILES = 'C:\\Program Files'

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('finds bundled Windows Cursor and Grok Build shims when PATH lacks them', () => {
    vi.stubEnv('PATH', '')
    vi.stubEnv('LOCALAPPDATA', LOCAL_APP_DATA)
    vi.stubEnv('ProgramFiles', PROGRAM_FILES)

    const userCursor = `${LOCAL_APP_DATA}\\Programs\\cursor\\resources\\app\\bin\\cursor.cmd`
    const systemCursor = `${PROGRAM_FILES}\\cursor\\resources\\app\\bin\\cursor.cmd`
    const userGrokInCursor = `${LOCAL_APP_DATA}\\Programs\\cursor\\resources\\app\\bin\\grok-build.cmd`

    // Per-user Cursor wins over system-wide Cursor, and WSL/SSH opens keep Cursor behavior.
    expect(
      resolveExternalEditorLaunchSpec('cursor', 'C:\\my repo', {
        platform: 'win32',
        homePath: WINDOWS_HOME,
        fileExists: (path) => path === userCursor || path === systemCursor,
        wslSharePath: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\my repo',
        targetIsDirectory: true
      })
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: userCursor,
      spawnArgs: ['--new-window', '--remote', 'wsl+Ubuntu', '/mnt/c/my repo']
    })

    // System-wide Cursor install works when per-user install is absent (also used by Remote SSH).
    expect(
      resolveExternalEditorExecutable('cursor', {
        platform: 'win32',
        homePath: WINDOWS_HOME,
        fileExists: (path) => path === systemCursor
      })
    ).toBe(systemCursor)

    // Real Windows Cursor installs ship grok-build.cmd inside cursor\resources\app\bin.
    expect(
      resolveExternalEditorLaunchSpec('grok-build', 'C:\\repo', {
        platform: 'win32',
        homePath: WINDOWS_HOME,
        fileExists: (path) => path === userGrokInCursor
      })
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: userGrokInCursor,
      spawnArgs: ['--new-window', 'C:\\repo']
    })
    expect(
      resolveExternalEditorExecutable('cursor', {
        platform: 'win32',
        homePath: WINDOWS_HOME,
        fileExists: (path) => path === userGrokInCursor
      })
    ).toBe(userGrokInCursor)

    // Plain cursor.cmd inside cursor\ does not satisfy an explicit grok-build request.
    expect(
      resolveExternalEditorExecutable('grok-build', {
        platform: 'win32',
        homePath: WINDOWS_HOME,
        fileExists: (path) => path === userCursor || path === systemCursor
      })
    ).toBe('grok-build')
  })
})
